# Freehands 1.7.0

[![CI](https://github.com/PRJXAI/pi-roam-freehands/actions/workflows/ci.yml/badge.svg)](https://github.com/PRJXAI/pi-roam-freehands/actions/workflows/ci.yml) · [MIT](LICENSE) · [Release notes](freehands/CHANGELOG.md)

Two icons inside the message box, beside **Send**, let you speak to the current session’s agent:

- **Record** (microphone) captures one voice note. Listen back and edit its transcript before you choose **Send to Pi**.
- **Live** (waveform): start **Talk to Pi** hands-free. **A pause sends your words without review.** A click does not start a separate provider call.

Hover any icon to read its name and what it does. While you record or talk, icons in the same place show the state and let you stop, mute or leave.

Both modes address the agent even in a chat between people. Transcription can be wrong. The agent can use tools and incur costs. Everyone with access to the conversation can read the messages.

[Setup, controls and API examples](freehands/README.md) · [Guida in italiano](freehands/docs/italiano.md)

## Install with Pi Roam

On the computer running **Pi Roam 1.12.x**, start Pi, then run this as its owner with Git and the `pi-roam` CLI on your PATH:

```sh
pi-roam plugin install https://github.com/PRJXAI/pi-roam-freehands@v1.7.0
```

Review the source and permissions at the prompt. Pi installs and enables **Freehands** from the tagged Git repository. The root `package.json` points Pi to [freehands/plugin.json](freehands/plugin.json) via `chord.plugins`. No manual copy, npm publish or separate checkout is needed. If you already installed a local copy, remove that source first to avoid a duplicate plugin name.

### Enable local speech

Plugin installation **does not** run a compiler, download recognition models or start recording. For **Record** and **Talk to Pi**, install the speech service once unless you already have a compatible local backend. On macOS or Linux, use the same OS account, Node.js 26.15.1+, stable Rust/Cargo (1.98.1+), a native linker and curl. Review the [installer](install-speech.mjs) and [model terms](speech/THIRD-PARTY-NOTICES.md) first. This finds Pi’s installed copy and runs its installer:

```sh
sources=$(pi-roam paths --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources') &&
repo=$(pi-roam plugin sources --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources.find(s => s.running?.url === "https://github.com/PRJXAI/pi-roam-freehands" && s.state.kind === "ready" && s.plugins.includes("mauromedda.freehands")).repository') &&
cd "$sources/$repo" &&
node install-speech.mjs
```

This builds the service and downloads the pinned Parakeet GGUF (~740 MB, CC BY 4.0). To use an existing matching file, append its absolute path to the last command. No Codex login or voice API key is required. See [setup](freehands/README.md#required-setup) for the alternative MLX backend on Apple Silicon.

### Optional: native microphone in Pi Roam for Mac

With the Rust speech service installed, the official Pi Roam app can use Core Audio instead of WebKit for **Record** and **Talk to Pi**. Close calls and run `node install-microphone.mjs` from the same directory as the speech installer. This requires Xcode Command Line Tools. The [installer](install-microphone.mjs) builds and signs the helper locally without opening the microphone.

On first use, allow pairing only if you just clicked **Record** or **Live** and the six digits match on this Mac. Keep the Pi window in front. macOS controls microphone permission and can ask again. Browsers and separate provider calls still use their own capture. See [pairing, permissions and removal](freehands/README.md#required-setup).

### Verify or remove

Run `pi-roam plugin list` and check that `mauromedda.freehands` is loaded. Open an existing unarchived conversation with **Read** and **Send** access as the local owner (Pi app or Chrome on Pi’s localhost port). Look for the microphone and waveform beside **Send**. Record additionally needs Pi’s Files plugin.

The command pins v1.7.0. To switch tags, close calls, remove the old source and install the new tag. To follow the default branch instead, omit `@v1.7.0` and use `pi-roam plugin update https://github.com/PRJXAI/pi-roam-freehands`. To uninstall:

```sh
pi-roam plugin remove https://github.com/PRJXAI/pi-roam-freehands
```

Plugin removal leaves local helpers, pairing, models and any chat uploads in place. To remove the optional microphone helper and its pairing, run `node install-microphone.mjs --remove` before removing the plugin. See the [guide](freehands/README.md#required-setup) for cleanup.

## Local speech engine

The [custom Rust service](speech/) runs on demand, not at Pi startup or plugin installation. It shares the pinned CPU engine and Silero segmentation approach of [pi-roam-voice 0.2.1](https://github.com/badlogic/pi-roam-voice/tree/3f6ba0f8657dcfe75f9c5135968b4db49070acfe). See [licences and attribution](speech/THIRD-PARTY-NOTICES.md). Its executable and private protocol are named `prxjai.voice.speech`; it is not a Pi Thing, HTTP service or external voice provider.

Live streams 16 kHz PCM in short batches. The 10 ms **feature stride** is not a latency guarantee. Silero evaluates 32 ms windows. After 192 ms of quiet the decoder can start; only identical audio at the final pause (~1.05 s) can reuse that work. Resumed speech invalidates it. The bridge bounds its queue and shuts down on a lost worker, malformed reply or overflow rather than sending a truncated turn. Record still performs one full-clip decode for review.

Unlike the reference, Pi replies use installed local voices after the matching assistant message is committed. No Supertonic models, streaming partial replies, automatic talk-over, remote listener or reconnect. Use **Skip audio** to interrupt playback. These choices keep the mic off while Pi answers and avoid repeating tools or speaking uncommitted text.

## Record a voice note

1. Click **Record** and allow microphone access. Pauses don’t stop recording. Click **Stop** (circled square) or let recording stop automatically at **28 seconds**. A **Voice.wav** attachment with the duration appears inside the message box. Use its **×** to discard it without uploading.
2. Click **Voice.wav** to open the preview. The microphone is off. Use **Play** to listen or replay. Review and edit the local transcript in the preview. It must not be blank or start with `/`. Editing the text does not change the audio.
3. Choose **Send to Pi** in the preview to share the note separately. Normal Send handles your typed draft and other files, not this local recording. Escape in the preview closes it without losing edits. Hiding the page, losing access or switching conversations discards the note.

Only **Send to Pi** attaches the recording (16 kHz mono WAV) through Pi’s built-in `pi.files`. The file and reviewed transcript form one message. The model reads the transcript, not the audio directly. Pi replies once in text, not aloud.

The WAV is a normal session upload on the conversation’s machine, which may be remote. Pi permissions govern access. **The file can remain even if the message fails.**

## Talk to Pi

- Click **Live** (waveform) once and allow microphone access. Your typed draft stays intact. Speak for **less than 26 seconds** per turn, then pause. Freehands detects the language locally each turn. This is not long-form dictation.
- Wait for Pi’s reply in the thread. Capture pauses during the reply, which Freehands reads aloud with an installed local voice when available. Listening resumes automatically for your next turn. **Replay** (speaker) repeats only the latest reply without asking Pi again. If playback fails, replay it or **Skip audio** to resume listening. On a Mac, check both output volume and mute. Freehands can warn but never changes them.
- Start typing or choose **Back to text** (keyboard) to stop audio. This does not cancel work already sent.

## Optional Live call

For Codex, check `codex login status` with an eligible ChatGPT account. For an independent API, configure `~/.config/pi-roam-freehands/providers.json` on Pi’s machine (permissions **0600**).

For a separate WebRTC conversation, right-click the **Live** icon, or focus it and press ↓, to open **Provider and model**. A click starts Talk to Pi instead. Choose Codex or a configured API profile, then click **Start live call**. Controls stay in the message box. The model follows your spoken language where supported.

**The separate Live call never invokes the Pi agent.** It posts both speakers’ captions to chat under your name as **Live · Microphone** and **Live · Voice**. Everyone with access can read them. Pi may use recent chat as context later. Audio goes to the selected service; retention and charges may apply even while muted. **Codex can start work outside Pi approvals.** Choose **End call** to stop.

## Development and verification

Use Node.js 26.15.1 or later and Chrome or Chromium (`CHROMIUM_BIN` if needed). From the checkout root:

```sh
npm ci --ignore-scripts
npm run format
npm run check
npm run test:install
npm test
npm run test:page
```

[CI](.github/workflows/ci.yml) checks a fresh npm install, the real CLI against a disposable Git mirror of HEAD and an isolated Pi, offline Swift audio conversion and signing, browser and component tests on Apple Silicon, plus locked Rust tests, formatting, Clippy and notice regeneration on Linux. No microphones, API keys or large models are needed. `test:install` requires a Git checkout and tests its committed revision; the other checks run against the working tree.

With stable Rust installed, run `npm run speech:test` for service tests. After explicit service installation and `npm ci`, run `npm run speech:bench -- /path/to/en.pcm /path/to/it.pcm 3` for the local Pi RPC benchmark using short generated English and Italian clips (16 kHz mono signed PCM16 LE). It uses an isolated server, checks one final per utterance and reports ready, full-clip, paced frame and post-pause timings separately. No audio is sent to an agent.

`format` writes Biome changes. `check` runs TypeScript, Biome and Pi Roam’s plugin validator. Run both test suites with isolated fixtures and synthetic media. Both measure that the icons stand inside Pi’s message box beside **Send**, wide and narrow. Set `FREEHANDS_SHOTS` to a folder to have `npm test` save a screenshot of each state there. Never use real credentials, a personal Pi server or live providers for tests. The plugin lives in `freehands/`; the repository root supplies the discovery metadata and optional local installers.

## License

Freehands’ original code and documentation are available under the [MIT License](LICENSE). Keep that license and the applicable [third-party notices](speech/THIRD-PARTY-NOTICES.md) with copies. Adapted pi-roam-voice code and the embedded Silero VAD weights retain their own MIT notices. This source release contains no prebuilt executable, Parakeet or Whisper weights, Supertonic models, or proprietary voices. Parakeet is a separate download under **CC BY 4.0**, not MIT.

Pi Roam, npm development packages, optional Python/MLX components and model files are obtained separately and retain their own terms. Browser/OS voices, Codex and external services are not licensed by this project. Check their terms before use or redistribution.
