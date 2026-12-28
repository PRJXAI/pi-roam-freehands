# Freehands 1.6.0

Two icons inside the message box, beside **Send**, let you speak to the current session’s agent:

- **Record** (microphone) captures one voice note. Listen back and edit its transcript before you choose **Send to Pi**.
- **Live** (waveform): start **Talk to Pi** hands-free. **A pause sends your words without review.** A click does not start a separate provider call.

Hover any icon to read its name and what it does. While you record or talk, icons in the same place show the state and let you stop, mute or leave.

Both modes address the agent even in a chat between people. Transcription can be wrong. The agent can use tools and incur costs. Everyone with access to the conversation can read the messages.

[Setup, controls and API examples](freehands/README.md) · [Guida in italiano](freehands/docs/italiano.md)

## Install on your Pi

1. Keep this checkout on the machine running Pi Roam (target: 1.12.0). As the Pi owner, open **This Pi → Plugins → Add plugin**.
2. In **Source**, enter the full path to the inner `freehands/` folder containing `plugin.json`, not the checkout root. Choose **Look up**, review the source and dependencies, then **Install**. Alternatively, run `pi-roam plugin install "$PWD/freehands"` from the checkout root and review the prompt. No npm install is needed for use.
3. Check that Freehands is enabled. Review pending changes before **Apply**. Follow [Required setup](freehands/README.md#required-setup) under **Plugins → Freehands** to build and install the local Rust service `prxjai.voice.speech` with `node install-speech.mjs` and cache the verified Parakeet model. The previous Apple Silicon MLX Whisper path is still available when Rust is not installed. Freehands never downloads it during use. No Apple language packs, Codex login or voice API key are needed for **Record** or **Talk to Pi**.

Use the local app or Chrome on Pi’s machine as the owner, at Pi’s actual localhost port without a tunnel or port forwarding. Open an existing, unarchived conversation with **Read** and **Send** access.

## Local speech engine

The [custom Rust service](speech/) runs on demand, not at Pi startup or plugin installation. It shares the pinned CPU engine and Silero segmentation approach of [pi-roam-voice 0.2.1](https://github.com/badlogic/pi-roam-voice/tree/3f6ba0f8657dcfe75f9c5135968b4db49070acfe). See [licences and attribution](speech/THIRD-PARTY-NOTICES.md). Its executable and private protocol are named `prxjai.voice.speech`; it is not a Pi Thing, HTTP service or external voice provider.

Live streams 16 kHz PCM in short batches. The 10 ms **feature stride** is not a latency guarantee. Silero evaluates 32 ms windows. After 192 ms of quiet the decoder can start; only identical audio at the final pause (~1.05 s) can reuse that work. Resumed speech invalidates it. The bridge bounds its queue and shuts down on a lost worker, malformed reply or overflow rather than sending a truncated turn. Record still performs one full-clip decode for review.

Unlike the reference, Pi replies use installed local voices after the matching assistant message is committed. No Supertonic models, streaming partial replies, automatic talk-over, remote listener or reconnect. Use **Skip audio** to interrupt playback. These choices keep the mic off while Pi answers and avoid repeating tools or speaking uncommitted text.

## Record a voice note

1. Click **Record** and allow microphone access. Pauses don’t stop recording. Click **Stop** (circled square) or let recording stop automatically at **28 seconds**. Either way, the note opens for review above the message box without sending.
2. The microphone is off. Use **Play** to listen or replay. Review and edit the local transcript in the preview. It must not be blank or start with `/`. Editing the text does not change the audio.
3. Choose **Send to Pi** or **Discard**. You also discard the preview if you press Escape, type in Pi’s main message box, hide the page, lose access or switch conversations.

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
npm test
npm run test:page
```

With stable Rust installed, run `npm run speech:test` for service tests. After explicit service installation and `npm ci`, run `npm run speech:bench -- /path/to/en.pcm /path/to/it.pcm 3` for the local Pi RPC benchmark using short generated English and Italian clips (16 kHz mono signed PCM16 LE). It uses an isolated server, checks one final per utterance and reports ready, full-clip, paced frame and post-pause timings separately. No audio is sent to an agent.

`format` writes Biome changes. `check` runs TypeScript, Biome and Pi Roam’s plugin validator. Run both test suites with isolated fixtures and synthetic media. Both measure that the icons stand inside Pi’s message box beside **Send**, wide and narrow. Set `FREEHANDS_SHOTS` to a folder to have `npm test` save a screenshot of each state there. Never use real credentials, a personal Pi server or live providers for tests. The installable source is `freehands/`; the root package and test harness are for development.
