use super::*;
use std::iter::repeat_n;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;
use vad::WINDOW;

struct Fake(&'static str);

impl Stt for Fake {
    fn transcribe(&self, _: &[f32], _: &AtomicBool) -> Result<Option<String>> {
        Ok(Some(self.0.into()))
    }
}

fn service() -> Service {
    Service::new(Box::new(Fake("Can you hear what I am saying?"))).unwrap()
}

#[test]
fn verifies_mapped_files_and_rejects_bad_size_or_digest() {
    // An actual multi-page file, pinned independently of the GGUF download.
    let silero = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/silero.bin");
    let sha = "215c9574948dc2f76aa2bcf4abf1a75f3d41e12fb9ffda61a43aaea22508aa36";
    let size = 1_238_532;
    assert!(verify(&silero, size, sha).is_ok());
    assert!(verify(&silero, size, &"0".repeat(64)).is_err());
    for wrong in [0, size - 1, size + 1] {
        assert!(verify(&silero, wrong, sha).is_err());
    }
    assert!(verify(silero.parent().unwrap(), size, sha).is_err());
    assert!(load(Path::new(".")).is_err());
}

#[test]
fn framing_eof_and_no_extra_lines() {
    let mut output = vec![];
    serve(
        service(),
        &b"F\x02\0\0\0\0\0R\0\0\0\0C\x02\0\0\0\0\0"[..],
        &mut output,
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(output).unwrap(),
        format!(
            "{READY}\n{{\"state\":\"quiet\"}}\n{{\"state\":\"reset\"}}\n{{\"state\":\"unclear\"}}\n"
        )
    );
}

#[test]
fn malformed_frame_cannot_be_followed_by_a_command() {
    for (op, size) in [
        (b'X', 0u32),
        (b'R', 2),
        (b'F', 0),
        (b'F', 3),
        (b'F', 32770),
        (b'C', 0),
        (b'C', 3),
        (b'C', 896002),
        (b'C', u32::MAX),
    ] {
        let mut frame = vec![op];
        frame.extend(size.to_le_bytes());
        frame.extend(b"R\0\0\0\0");
        let mut output = vec![];
        assert!(serve(service(), &frame[..], &mut output).is_err());
        assert_eq!(output, format!("{READY}\n").as_bytes());
    }
    for partial in [b"C\x02".as_slice(), b"F\x02\0\0\0\0"] {
        assert!(serve(service(), partial, io::sink()).is_err());
    }
}

#[test]
fn onset_preroll_resume_and_exact_pause_prediction() {
    let mut stream = Segmenter::new();
    let script = repeat_n(0.0, 40)
        .chain(repeat_n(1.0, 10))
        .chain(repeat_n(0.0, 10))
        .chain(repeat_n(1.0, 6))
        .chain(repeat_n(0.0, 34));
    stream.follow(script);
    let pcm: Vec<_> = (0..100 * WINDOW).map(|i| i as f32 / 65536.0).collect();
    let events: Vec<_> = pcm
        .chunks(160)
        .flat_map(|chunk| stream.accept(chunk))
        .collect();
    let [
        Event::Start,
        Event::Pause(first),
        Event::Resume,
        Event::Pause(last),
        Event::End(ended),
    ] = &events[..]
    else {
        panic!("wrong events")
    };
    assert!(first.len() < last.len());
    assert_eq!(last, ended);
    assert_eq!(ended, &pcm[46 * WINDOW - 12000..100 * WINDOW - 16800]);
    assert!(!stream.speaking());
}

#[test]
fn only_a_final_discards_the_next_onset_in_a_coalesced_frame() {
    for (result, state) in [("Yes.", "final"), ("Um...", "unclear")] {
        let mut s = Service::new(Box::new(Fake(result))).unwrap();
        s.stream.follow(
            repeat_n(1.0, 6)
                .chain(repeat_n(0.0, 34))
                .chain(repeat_n(1.0, 31)),
        );
        assert_eq!(
            s.feed(&vec![0.1; 16 * WINDOW]).unwrap(),
            json!({"state":"hearing"})
        );
        assert_eq!(
            s.feed(&vec![0.1; 23 * WINDOW]).unwrap(),
            json!({"state":"hearing"})
        );
        let tail = vec![0.27; 31 * WINDOW - 1];
        let end = s.feed(&[&[0.1; WINDOW][..], &tail].concat()).unwrap();
        assert_eq!(end["state"], state);
        assert!(!s.stream.speaking());
        if state == "unclear" {
            // Complete the split window and finish the next turn. The decoder
            // must receive the entire onset, including its non-aligned tail.
            let (tx, rx) = channel();
            s.decoder = Decoder::new(Box::new(Capture(tx))).unwrap();
            s.stream.follow(repeat_n(1.0, 31).chain(repeat_n(0.0, 34)));
            assert_eq!(s.feed(&[0.31]).unwrap()["state"], "hearing");
            s.feed(&vec![0.0; 20 * WINDOW]).unwrap();
            assert_eq!(s.feed(&vec![0.0; 14 * WINDOW]).unwrap()["state"], "final");
            let pcm = rx.recv_timeout(Duration::from_secs(2)).unwrap();
            assert_eq!(&pcm[..tail.len()], &tail);
            assert_eq!(pcm[tail.len()], 0.31);
            continue;
        }
        s.stream.follow(repeat_n(1.0, 6));
        assert_eq!(
            s.feed(&vec![0.1; 5 * WINDOW + 1]).unwrap()["state"],
            "quiet"
        );
        assert_eq!(s.feed(&vec![0.1; WINDOW - 1]).unwrap()["state"], "hearing");
    }
}

#[test]
fn overlong_is_latched_and_never_ends_as_a_partial() {
    let mut s = service();
    s.stream.follow(repeat_n(1.0, LIMIT / WINDOW + 1));
    for _ in 0..28 {
        assert_eq!(s.feed(&[0.2; vad::RATE]).unwrap()["state"], "hearing");
    }
    assert_eq!(s.feed(&[0.2; WINDOW]).unwrap(), json!({"state":"long"}));
    assert_eq!(s.feed(&[0.0; vad::RATE]).unwrap(), json!({"state":"long"}));
    assert_eq!(s.request(b'R', vec![]).unwrap()["state"], "reset");
    assert_eq!(s.feed(&[0.0; WINDOW]).unwrap()["state"], "quiet");
}

struct Capture(Sender<Vec<f32>>);

impl Stt for Capture {
    fn transcribe(&self, pcm: &[f32], _: &AtomicBool) -> Result<Option<String>> {
        self.0.send(pcm.to_vec())?;
        Ok(Some("Hello.".into()))
    }
}

#[test]
fn reviewed_clip_is_gated_but_never_cut_at_internal_silence() {
    let (tx, rx) = channel();
    let mut s = Service::new(Box::new(Capture(tx))).unwrap();
    assert_eq!(
        s.request(b'C', vec![0.0; LIMIT]).unwrap()["state"],
        "unclear"
    );
    assert!(rx.try_recv().is_err());
    let scene: Vec<_> = voicelike::scene()
        .into_iter()
        .map(|x| x as f32 / 32768.0)
        .collect();
    let clip = [scene.clone(), vec![0.0; 32000], scene].concat();
    let reply = s.request(b'C', clip.clone()).unwrap();
    assert_eq!(reply["state"], "final");
    assert_eq!(reply["cached"], false);
    assert_eq!(rx.recv().unwrap(), clip);
}

#[test]
fn ahead_requires_exact_audio_not_just_equal_length() {
    let (tx, rx) = channel();
    let mut decoder = Decoder::new(Box::new(Capture(tx))).unwrap();
    decoder.pause(vec![0.25, 0.5]);
    assert_eq!(rx.recv().unwrap(), vec![0.25, 0.5]);
    assert_eq!(decoder.finish(vec![0.25, 0.6]).unwrap()["cached"], false);
    assert_eq!(rx.recv().unwrap(), vec![0.25, 0.6]);
    decoder.pause(vec![0.25]);
    assert_eq!(rx.recv().unwrap(), vec![0.25]);
    assert_eq!(decoder.finish(vec![0.25]).unwrap()["state"], "final");
    assert!(rx.try_recv().is_err());
}

#[test]
fn failed_inference_is_not_mistaken_for_silence() {
    struct Broken;
    impl Stt for Broken {
        fn transcribe(&self, _: &[f32], _: &AtomicBool) -> Result<Option<String>> {
            anyhow::bail!("fixture failure")
        }
    }
    let mut decoder = Decoder::new(Box::new(Broken)).unwrap();
    decoder.pause(vec![0.1]);
    assert!(decoder.finish(vec![0.1]).is_err());
    assert!(decoder.finish(vec![0.2]).is_err());
}

struct WaitForCancel(Sender<bool>);

impl Stt for WaitForCancel {
    fn transcribe(&self, _: &[f32], stop: &AtomicBool) -> Result<Option<String>> {
        self.0.send(false)?;
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !stop.load(Ordering::Relaxed) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        self.0.send(stop.load(Ordering::Relaxed))?;
        Ok(Some("Obsolete.".into()))
    }
}

#[test]
fn resume_and_reset_cancel_without_waiting_for_ahead() {
    let (tx, rx) = channel();
    let mut s = Service::new(Box::new(WaitForCancel(tx))).unwrap();
    s.stream.follow(
        repeat_n(1.0, 6)
            .chain(repeat_n(0.0, 7))
            .chain(repeat_n(1.0, 2))
            .chain(repeat_n(0.0, 7)),
    );
    for windows in [13, 9] {
        assert_eq!(
            s.feed(&vec![0.1; windows * WINDOW]).unwrap(),
            json!({"state":"hearing"})
        );
        if windows == 9 {
            assert!(rx.recv_timeout(Duration::from_secs(1)).unwrap());
        }
        assert!(!rx.recv_timeout(Duration::from_secs(1)).unwrap());
    }
    assert_eq!(s.request(b'R', vec![]).unwrap()["state"], "reset");
    assert!(rx.recv_timeout(Duration::from_secs(1)).unwrap());
    assert_eq!(s.feed(&[0.0; WINDOW]).unwrap(), json!({"state":"quiet"}));
}

#[test]
fn multilingual_text_and_guard() {
    let id = text::identifier().unwrap();
    for (phrase, lang) in [
        ("Can you hear what I am saying?", "en"),
        ("Il microfono funziona", "it"),
        ("Ciao!", "it"),
        ("Sì.", "it"),
        ("Yes!", "en"),
        ("Bonjour, comment allez-vous aujourd’hui ?", "fr"),
        ("Guten Tag, wie geht es Ihnen heute?", "de"),
    ] {
        assert!(text::clear(phrase));
        assert_eq!(text::language(&id, phrase), lang);
    }
    for unclear in [
        "",
        "...",
        "Um ... uh",
        "[music]",
        "[background noise].",
        "Hmmm...",
        "Ehm!",
        "\0Bad",
        &"å".repeat(2049),
    ] {
        assert!(!text::clear(unclear));
    }
}
