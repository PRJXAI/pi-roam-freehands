# Freehands

## [1.7.0-rc.1] - 2027-01-02

- Record leaves a removable Voice.wav attachment inside the input. Click the filename to review and send. No automatic upload.
- Optional macOS microphone companion for Live and Record. Pair once per owner sign-in in the official app; macOS permission is still required.
- Capture stops for mute, playback and review. Live feeds the local Rust service without returning raw audio to the page. Browser and external calls keep WebRTC/WebKit capture.

## [1.6.0] - 2026-12-28

First public source release, under MIT for Freehands’ own code and documentation.

- Install directly from the tagged Git repository with `pi-roam plugin install`.
- Talk to the current Pi agent with one press of Live. Capture pauses for the reply, then resumes. Replay does not submit a second request.
- Review a voice note, edit its transcript and explicitly send both together.
- Build the optional local Rust service with pinned dependencies and verified model weights. See the setup guide for third-party terms and the alternative MLX backend.
- Includes English and Italian documentation, CLI installation checks and browser and Rust regression tests.
