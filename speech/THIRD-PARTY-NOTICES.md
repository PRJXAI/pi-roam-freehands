# prxjai.voice.speech — third-party notices

Keep the Freehands MIT license (`LICENSE` at the repository root), these
notices and the `licenses/` directory with distributed binaries. The local
installer copies all three alongside the executable. Third-party terms are
not replaced by the Freehands license.

## pi-roam-voice

The CPU inference crate `speech-engine` comes from [Mario Zechner's pi-roam-voice](https://github.com/badlogic/pi-roam-voice/tree/3f6ba0f8657dcfe75f9c5135968b4db49070acfe/speech),
commit `3f6ba0f8657dcfe75f9c5135968b4db49070acfe`, pinned by Cargo. The same
commit provided `speech/crates/server/src/{vad,segmenter,voicelike}.rs`,
`tests/fixtures/voicelike.json` (probabilities only here), and the Silero asset.
Copyright (c) 2026 Mario Zechner, [MIT](licenses/pi-roam-voice-MIT.txt).

Adaptations here: fixed endpoint settings, discard on overflow or completed
turn, preview from the detector's buffer, and self-contained tests of the
synthetic scene. Only `load_stt` is used. This is a separate pipe service,
not the upstream server; it neither ships nor uses any voice synthesis model.

The dependency also has text preprocessing for TTS based on
[Supertone’s code](https://github.com/supertone-inc/supertonic/tree/1e9799e964ea4c0dad7cde993b65c3c813a7b373),
Copyright (c) 2025 Supertone Inc. ([MIT](licenses/supertone-MIT.txt)).
Freehands does not call that TTS path. No Supertonic models or voices are included.

## Silero VAD 6.3

Copyright (c) 2020-present Silero Team, [MIT](licenses/silero-vad-MIT.txt).
The [v6.3](https://github.com/snakers4/silero-vad/tree/v6.3) 16 kHz network
weights are embedded as `assets/silero.bin`, in the plain-number layout
prepared by pi-roam-voice. SHA-256:
`215c9574948dc2f76aa2bcf4abf1a75f3d41e12fb9ffda61a43aaea22508aa36`.

## Parakeet TDT 0.6B v3 (not included)

[Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
by NVIDIA Corporation is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
([license text](licenses/CC-BY-4.0.txt)). Changed by [handy-computer](https://huggingface.co/handy-computer)
for [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp): converted
NVIDIA revision `6d590f7` to GGUF, quantized to 8 bits. We use this community
[Q8_0 conversion](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/tree/d8d8c32cb2017c57e5307767343e97870f8a7f53)
unchanged. See the [conversion notice](licenses/parakeet-NOTICE.txt) from
[the same revision](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/blob/d8d8c32cb2017c57e5307767343e97870f8a7f53/NOTICE).
No warranty (license section 5); no NVIDIA endorsement is implied. If you share
weights, retain attribution, license, source and modification notices and
identify any additional changes.

## Text language identification and Rust crates

[rust-py3langid](https://github.com/markusmobius/rust-py3langid) includes the
py3langid language identification model. Copyright (c) 2011 Marco Lui,
2021 Adrien Barbaresi, 2026 Ilya Pyshkin. Original research by Marco Lui
and Tim Baldwin. The BSD-3-Clause notice and the notices for the remaining
Cargo dependencies, including Unicode data, are in
[licenses/rust-crates.txt](licenses/rust-crates.txt). After a lockfile change,
run `cargo fetch --locked` and `python3 tests/notices.py` from this directory.

Additional MIT credits for Rust Project code: Copyright 2013 The Rust
Project Developers (`flate2/src/bufreader.rs`) and Copyright 2015 The Rust
Project Developers (`rustc-hash` in `icu_provider/src/marker.rs`). See the
MIT permission and disclaimer in [the crate notices](licenses/rust-crates.txt).
