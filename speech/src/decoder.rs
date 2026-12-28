//! One inference worker, one waiting slot. A pause must never block the
//! microphone or create unbounded work, even if fed faster than real time.

use crate::text;
use anyhow::Result;
use serde_json::{Value, json};
use speech_engine::Stt;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, TryRecvError, sync_channel};

struct Audio {
    pcm: Vec<f32>,
    stop: AtomicBool,
}

struct Job {
    audio: Arc<Audio>,
    reply: SyncSender<Result<Option<String>>>,
}

struct Pending {
    audio: Arc<Audio>,
    result: Receiver<Result<Option<String>>>,
}

impl Pending {
    fn new(pcm: Vec<f32>) -> (Self, Job) {
        let audio = Arc::new(Audio {
            pcm,
            stop: AtomicBool::new(false),
        });
        let (reply, result) = sync_channel(1);
        (
            Self {
                audio: audio.clone(),
                result,
            },
            Job { audio, reply },
        )
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.audio.stop.store(true, Ordering::Relaxed);
    }
}

pub struct Decoder {
    jobs: SyncSender<Job>,
    ahead: Option<Pending>,
    languages: rust_py3langid::Identifier,
}

impl Decoder {
    pub fn new(model: Box<dyn Stt>) -> Result<Self> {
        let languages = text::identifier()?;
        let (jobs, queue) = sync_channel::<Job>(1);
        std::thread::spawn(move || {
            for Job { audio, reply } in queue {
                if !audio.stop.load(Ordering::Relaxed) {
                    let text = model.transcribe(&audio.pcm, &audio.stop);
                    let _ = reply.send(text); // reset/resume drops the receiver
                }
            }
        });
        Ok(Self {
            jobs,
            ahead: None,
            languages,
        })
    }

    pub fn cancel(&mut self) {
        self.ahead = None;
    }

    pub fn pause(&mut self, samples: Vec<f32>) {
        self.cancel();
        let (pending, job) = Pending::new(samples);
        if self.jobs.try_send(job).is_ok() {
            self.ahead = Some(pending);
        }
    }

    pub fn finish(&mut self, samples: Vec<f32>) -> Result<Value> {
        let (result, cached) = match self.ahead.take().filter(|a| a.audio.pcm == samples) {
            Some(same) => match same.result.try_recv() {
                Ok(text) => (text, true),
                Err(TryRecvError::Empty) => (same.result.recv()?, false),
                Err(e) => return Err(e.into()),
            },
            None => {
                let (pending, job) = Pending::new(samples);
                self.jobs.send(job)?;
                (pending.result.recv()?, false)
            }
        };
        let Some(text) = result?.filter(|t| text::clear(t)) else {
            return Ok(json!({"state":"unclear"}));
        };
        let language = text::language(&self.languages, &text);
        Ok(json!({"state":"final", "text":text, "language":language, "cached":cached}))
    }
}
