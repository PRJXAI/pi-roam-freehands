//! Adapted from pi-roam-voice's segmenter (MIT; see THIRD-PARTY-NOTICES.md).
//! Keep the same pre-roll and look-ahead, with one fixed pause and a hard limit.

use crate::vad::{Detector, RATE, WINDOW};

pub const LIMIT: usize = 28 * RATE;
const PREROLL: usize = 750 * RATE / 1000;
/// Windows of silence before `Event::Pause`: 0.192 s.
const PAUSE: usize = 6;

pub enum Event {
    Start,
    /// A pause began: the utterance should it end here.
    Pause(Vec<f32>),
    /// The speaker went on after a pause.
    Resume,
    End(Vec<f32>),
    Long,
}

fn detector() -> Detector {
    Detector::new(0.5, 0.8 + 0.25, 0.15)
}

/// A reviewed clip is a *single* decode. Silero only gates it, never trims it.
pub fn has_speech(samples: &[f32]) -> bool {
    let mut vad = detector();
    samples.as_chunks::<WINDOW>().0.iter().any(|window| {
        vad.accept(window);
        vad.speaking().is_some()
    })
}

pub struct Segmenter {
    vad: Detector,
    /// `Pause` was said and nobody has spoken since.
    paused: bool,
    pending: Vec<f32>,
    /// Rolling pre-roll up to detection; then only the prefix before the
    /// detector's start. The detector itself keeps the rest of the audio.
    history: Vec<f32>,
}

impl Segmenter {
    pub fn new() -> Self {
        Self {
            vad: detector(),
            paused: false,
            pending: vec![],
            history: vec![],
        }
    }

    pub fn speaking(&self) -> bool {
        self.vad.speaking().is_some()
    }

    pub fn reset(&mut self) {
        self.vad.reset();
        self.paused = false;
        self.pending.clear();
        self.history.clear();
    }

    #[cfg(test)]
    pub fn follow(&mut self, probabilities: impl DoubleEndedIterator<Item = f32>) {
        self.vad.script = probabilities.rev().collect();
    }

    /// Keep a coalesced frame's tail until the endpoint decision. Unclear
    /// leaves the mic live: dropping even a partial window could lose the
    /// first word of the next turn. Only a final pauses capture.
    pub fn accept(&mut self, samples: &[f32]) -> Vec<Event> {
        let mut events = vec![];
        self.pending.extend_from_slice(samples);
        if self.pending.len() < WINDOW {
            return events;
        }
        let pending = std::mem::take(&mut self.pending);
        let (windows, tail) = pending.as_chunks::<WINDOW>();
        for (index, window) in windows.iter().enumerate() {
            self.window(window, &mut events);
            if matches!(events.last(), Some(Event::End(_))) {
                self.pending
                    .extend_from_slice(&pending[(index + 1) * WINDOW..]);
                return events;
            }
            if matches!(events.last(), Some(Event::Long)) {
                return events;
            }
        }
        self.pending.extend_from_slice(tail);
        events
    }

    fn window(&mut self, window: &[f32], events: &mut Vec<Event>) {
        let speaking = self.speaking();
        let ended = self.vad.accept(window);
        let fed = self.vad.seen;
        if !speaking {
            self.history.extend_from_slice(window);
            if self.history.len() > PREROLL {
                self.history.drain(..self.history.len() - PREROLL);
            }
            if let Some(start) = self.vad.speaking() {
                self.history
                    .truncate(start.saturating_sub(fed - self.history.len()));
                events.push(Event::Start);
            }
        }
        if let Some(audio) = ended {
            if self.history.len() + audio.len() > LIMIT {
                events.push(Event::Long);
            } else {
                self.history.extend(audio);
                events.push(Event::End(std::mem::take(&mut self.history)));
            }
            self.reset();
            return;
        }
        let Some(start) = self.vad.speaking() else {
            return;
        };
        let pause = self.vad.pause();
        // Exclude the end pause, but not internal pauses. Also cap the detector
        // buffer if a borderline signal keeps it indefinitely undecided.
        let end = pause.map_or(fed, |(_, end)| end);
        if self.history.len() + end - start > LIMIT || fed - start > LIMIT + 2 * RATE {
            events.push(Event::Long);
            self.reset();
            return;
        }
        match pause {
            Some((silent, end)) if silent >= PAUSE * WINDOW && !self.paused => {
                self.paused = true;
                if let Some(audio) = self.vad.ahead(end) {
                    events.push(Event::Pause([&self.history[..], audio].concat()));
                }
            }
            None if self.paused => {
                self.paused = false;
                events.push(Event::Resume);
            }
            _ => {}
        }
    }
}
