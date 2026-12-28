//! prxjai.voice.speech v1: a single, parent-owned local stream.

mod decoder;
mod segmenter;
mod text;
mod vad;
#[cfg(test)]
mod voicelike;

use anyhow::{Context, Result, ensure};
use decoder::Decoder;
use memmap2::Mmap;
use segmenter::{Event, LIMIT, Segmenter};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use speech_engine::{MODELS, Stt};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const READY: &str = r#"{"service":"prxjai.voice.speech","version":1,"state":"ready"}"#;
const MAX_FEED_BYTES: usize = 32768;

fn verify(path: &Path, size: u64, sha256: &str) -> Result<()> {
    ensure!(path.symlink_metadata()?.is_file(), "expected regular file");
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && size > 0 && metadata.len() == size,
        "invalid model size"
    );
    // SAFETY: the owner provisions immutable files in a private directory by
    // rename. No writes or truncation are permitted during verification/load.
    // This read-only map drops before the engine creates its GGUF mapping.
    let bytes = unsafe { Mmap::map(&file)? };
    ensure!(bytes.len() as u64 == size, "model size changed");
    use std::fmt::Write as _;
    let mut digest = String::with_capacity(64);
    for byte in Sha256::digest(&bytes[..]) {
        write!(digest, "{byte:02x}")?;
    }
    ensure!(digest == sha256, "invalid model");
    // Fail if the model was replaced during the (potentially slow) hash.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let now = path.symlink_metadata()?;
        ensure!(
            now.is_file()
                && now.dev() == metadata.dev()
                && now.ino() == metadata.ino()
                && now.len() == size
                && now.modified()? == metadata.modified()?,
            "model changed"
        );
    }
    Ok(())
}

fn load(dir: &Path) -> Result<Box<dyn Stt>> {
    ensure!(
        dir.is_absolute() && dir.is_dir(),
        "expected absolute model directory"
    );
    let model = MODELS
        .iter()
        .find(|m| m.path.starts_with("parakeet/"))
        .context("missing pin")?;
    let path = dir.join(model.path);
    ensure!(
        dir.join("parakeet").symlink_metadata()?.is_dir(),
        "invalid model folder"
    );
    verify(&path, model.size, model.sha256)?;
    // load_stt reopens by path, maps during load, and warms up. The parent
    // must keep its private model directory immutable throughout startup.
    speech_engine::load_stt(dir)
}

struct Service {
    stream: Segmenter,
    decoder: Decoder,
    overflow: bool,
}

impl Service {
    fn new(model: Box<dyn Stt>) -> Result<Self> {
        segmenter::has_speech(&[0.0; vad::WINDOW]); // warm Silero too
        Ok(Self {
            stream: Segmenter::new(),
            decoder: Decoder::new(model)?,
            overflow: false,
        })
    }

    fn feed(&mut self, pcm: &[f32]) -> Result<Value> {
        if self.overflow {
            return Ok(json!({"state":"long"}));
        }
        for event in self.stream.accept(pcm) {
            match event {
                Event::Start | Event::Resume => self.decoder.cancel(),
                Event::Pause(samples) => self.decoder.pause(samples),
                Event::End(samples) => {
                    let result = self.decoder.finish(samples)?;
                    if result["state"] == "final" {
                        self.stream.reset();
                    }
                    return Ok(result);
                }
                Event::Long => {
                    self.decoder.cancel();
                    self.overflow = true; // never post a truncated tail
                    return Ok(json!({"state":"long"}));
                }
            }
        }
        Ok(json!({"state": if self.stream.speaking() { "hearing" } else { "quiet" }}))
    }

    fn request(&mut self, op: u8, pcm: Vec<f32>) -> Result<Value> {
        if op == b'F' {
            return self.feed(&pcm);
        }
        self.decoder.cancel();
        self.stream.reset();
        if op == b'R' {
            self.overflow = false;
            Ok(json!({"state":"reset"}))
        } else if segmenter::has_speech(&pcm) {
            self.decoder.finish(pcm)
        } else {
            Ok(json!({"state":"unclear"}))
        }
    }
}

fn serve(mut service: Service, mut input: impl Read, mut output: impl Write) -> Result<()> {
    writeln!(output, "{READY}")?;
    output.flush()?;
    let mut op = [0];
    while input.read(&mut op)? != 0 {
        let mut count = [0; 4];
        input.read_exact(&mut count)?;
        let n = u32::from_le_bytes(count) as usize;
        // Never allocate or attempt to re-synchronize an invalid frame.
        let valid = match op[0] {
            b'R' => n == 0,
            b'F' => (2..=MAX_FEED_BYTES).contains(&n),
            b'C' => (2..=2 * LIMIT).contains(&n),
            _ => false,
        };
        ensure!(valid && n.is_multiple_of(2), "invalid request");
        let mut data = vec![0; n];
        input.read_exact(&mut data)?;
        let pcm = data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| i16::from_le_bytes(*p) as f32 / 32768.0)
            .collect();
        writeln!(output, "{}", service.request(op[0], pcm)?)?;
        output.flush()?;
    }
    Ok(())
}

fn run() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let dir = PathBuf::from(args.next().context("missing model directory")?);
    ensure!(args.next().is_none(), "unexpected arguments");
    let service = Service::new(load(&dir)?)?;
    serve(service, io::stdin().lock(), io::stdout().lock())
}

fn main() -> ExitCode {
    // Neither paths, PCM, transcripts nor engine errors belong in logs.
    std::panic::set_hook(Box::new(|_| std::process::exit(1)));
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests;
