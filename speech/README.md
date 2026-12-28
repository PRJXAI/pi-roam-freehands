# prxjai.voice.speech

Persistent local CPU recognition, one warm child per Pi server generation. No listener,
network client, credentials, telemetry or audio files. The parent owns startup,
idle policy, restarts and all decisions about what to do with a transcript.

## Build and model

Run in `speech/` with Rust 1.98.1 or later and the platform linker. The first
build fetches the locked crates and the pinned Rust engine. After `cargo fetch
--locked`, use `--frozen` for an offline build.

```sh
export CARGO_TARGET_DIR="$(pwd)/target"
cargo test --locked --release
cargo build --locked --release
bin="$CARGO_TARGET_DIR/release/freehands-speech"
# To install on macOS/Linux, run node install-speech.mjs from the project root.
```

Pass **one absolute directory**, not the GGUF filename, as the first argument.
The parent or operator must first provision the following file beneath it:

- `parakeet/parakeet-tdt-0.6b-v3-Q8_0.gguf` — [pinned download](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/d8d8c32cb2017c57e5307767343e97870f8a7f53/parakeet-tdt-0.6b-v3-Q8_0.gguf)
- `739508576` bytes, SHA-256 `5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7`
- NVIDIA Parakeet TDT 0.6B v3, CC BY 4.0, converted by handy-computer.
  See [notices](THIRD-PARTY-NOTICES.md) and [license](licenses/CC-BY-4.0.txt).

Use a private, trusted directory. Publish a verified complete file by rename
before starting the child. Never update in place or swap files during startup:
the service verifies the file size and SHA-256 against the pinned engine's
`MODELS` using a read-only memory map. It checks the file identity again on
Unix and releases the verification map before `load_stt` reopens the path
and maps the GGUF for loading. These checks do not protect against a writer
changing or truncating a mapped file. Install whole files while stopped.

Hashing still touches every page. RustCrypto `sha2` uses CPU acceleration
where supported (including ARMv8 SHA-2), with the same pinned digest and
no platform-specific build flags. The engine repacks tensors for CPU
inference; this is not zero-copy inference. Silero weights are decoded at
compile time into the executable's read-only data, not a second heap buffer.
PCM travels over bounded pipes, not files. No runtime download is required.

## Pipe protocol v1

After checking and warming the models, stdout emits exactly
`{"service":"prxjai.voice.speech","version":1,"state":"ready"}` and a newline.
Send one opcode byte, an unsigned 32-bit little-endian **byte** count, and
that many bytes of mono 16 kHz signed 16-bit little-endian PCM. One JSON line
is flushed per command. Invalid framing, bad startup or broken transport exits
nonzero without logging payloads. EOF between operations exits normally.

- `R`, 0 bytes → `reset`: discard partial audio and cancel any pending guess.
- `F`, 2–32,768 even bytes → `quiet` or `hearing`. Silero uses 512 samples per
  window, 150 ms minimum speech, 750 ms pre-roll and 0.8 + 0.25 s endpoint
  silence. Keep sending PCM including quiet frames: no wall-clock endpoint.
  At a pause (~192 ms) a single worker can start Parakeet early; resume cancels
  it. Only an exact sample match can reuse the result. At End, `final` discards any tail of the
  same frame (the parent mutes during the reply). `unclear` keeps the full
  tail, including any partial window, for continued listening. A turn beyond
  28 s including pre-roll and
  internal pauses returns `long`; all later `F` return `long` until `R`.
- `C`, 2–896,000 even bytes → `final` or `unclear`: discard the live turn,
  check that speech is present, and recognize the entire reviewed clip once.
  This never posts a message.

Only finals carry text (at most 4,096 UTF-8 bytes), a best-effort `language`
inferred from text among the model's 25 languages, and `cached` indicating a
completed speculative match. Short/mixed speech can be ambiguous. Silero and
the filler guard reduce false positives but cannot distinguish a nearby person
or TV from intended speech.

## Exercise a real release binary

Use generated speech only, not microphone recordings. Example on macOS with
installed system voices and FFmpeg, with `models` set to the absolute model
directory and `bin` as above:

```sh
fixtures=$(mktemp -d)
say -v Samantha -o "$fixtures/en.aiff" 'Can you hear what I am saying?'
say -v Alice -o "$fixtures/it.aiff" 'Ciao, mi senti? Vorrei sapere se il microfono funziona.'
for lang in en it; do
  ffmpeg -loglevel error -i "$fixtures/$lang.aiff" -ar 16000 -ac 1 -f s16le "$fixtures/$lang.pcm"
done
python3 tests/soak.py "$bin" "$models" "$fixtures/en.pcm" "$fixtures/it.pcm" --rounds 5 --pace live
```

The standard-library harness checks silence/noise, reset during a pause, a
short hesitation, a single clip across long silence, overflow and EOF. It
then alternates English and Italian in the same process, timing pipe round
trips for non-final 10 ms frames, the frame completing the pause and full `C`
recognition separately. `cold_ms` is process start to ready (not a disk cache
flush); `silence_fed_ms` is added audio after the fixture, **not** included
in `final_after_pause_ms`. `--pace live` paces the timed stream, `pause`
(default) only its trailing silence, `none` neither. Unpaced input may reach
End before the decode completes. A fast cached final is not a claim that full
recognition or the end-of-speech pause takes 10 ms.
