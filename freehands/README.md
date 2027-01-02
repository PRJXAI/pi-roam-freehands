# Freehands

1.7.0-rc.1 · For Italian instructions, open **Italiano**.

Two icons inside the message box, beside **Send**, let you speak to the agent in your current session:

- **Record** (microphone) captures one voice note. Review it before you choose **Send to Pi**.
- **Live** (waveform) starts **Talk to Pi** hands-free. **A pause sends your words without review.**

Hover any icon to read its name and what it does. While you record or talk, icons in the same place show the state and let you stop, mute or leave.

Both modes address the agent even in a chat between people. Transcription can be wrong. The agent can use tools and incur costs. Everyone with access to the conversation can read the messages.

For a separate Live call with Codex or an API, right-click the **Live** icon, or focus it and press ↓, to open **Provider and model**. A click starts Talk to Pi instead.

## Required setup

Install once per Pi (see **Install or update**). Sign in as the **Pi owner** on Pi’s machine. Use the local app or Chrome at Pi’s actual `http://localhost` or `http://127.0.0.1` port. Remote clients, tunnels and forwarded ports are not supported. Open an existing conversation that isn’t archived and where you have **Read** and **Send** access.

**Recommended for Record and Talk to Pi:** install `prxjai.voice.speech` as the account running Pi. From the trusted project root (not the inner `freehands/` folder), with Node 26, current stable Rust/Cargo, a native compiler and curl:

Use the GitHub copy installed by Pi with the commands below. If you are already in the project root, run only the last line.

```sh
sources=$(pi-roam paths --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources') &&
repo=$(pi-roam plugin sources --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources.find(s => s.running?.url === "https://github.com/PRJXAI/pi-roam-freehands" && s.state.kind === "ready" && s.plugins.includes("mauromedda.freehands")).repository') &&
cd "$sources/$repo" &&
node install-speech.mjs
```

This explicit step builds the Rust CPU service and downloads NVIDIA Parakeet TDT 0.6B v3 (25 European languages including English and Italian, CC BY 4.0, handy-computer Q8_0 conversion, ~740 MB from Hugging Face). To use your own copy of this exact model, append the absolute GGUF path. The installer verifies SHA-256. See `speech/THIRD-PARTY-NOTICES.md` in the project for sources and licences. Rebuild on updates with calls closed and the plugin disabled, then enable Freehands.

The first local request can take several seconds before the mic opens. The service accepts one local session at a time, resets speech state between calls and exits after ten minutes idle. It uses private pipes, no network listener, telemetry or audio files. Models stay in `~/.local/share/pi-roam-freehands/prxjai.voice.speech/` until removed. A damaged installation stops local speech; it never switches to a remote service. To uninstall, disable the plugin and remove only that service directory.

**Optional native microphone for the Mac app (1.7 preview).** In a trusted checkout of this preview, install the plugin with `pi-roam plugin install .` if you do not already use this checkout. The older v1.6.0 tag below does not include this option. After installing Rust speech, with the Xcode command line tools available and voice calls closed, run `node install-microphone.mjs` at the project root. This builds and locally signs a small Swift/Core Audio companion, `prxjai.voice.microphone`. Installation does not start capture.

1. In the official Pi Roam app on this Mac, click **Live** or **Record**. The first time, compare the six digits beside Send with the Mac prompt. Allow only if you just clicked and the codes match. macOS may also ask for microphone permission. Keep the Pi window in front. Declining stops the attempt; there is no automatic browser retry.
2. Subsequent clicks from the same paired Pi sign-in use Core Audio instead of WebKit. macOS controls permission and may ask again after changes. Mute, playback and review stop hardware capture. Changing windows, leaving the conversation, typing or losing access ends capture. **Live** sends only recognized words to Pi. **Record** returns the stopped clip to this page for review; upload still needs **Send to Pi**. The helper does not save audio.
3. Pairing is limited to one Pi server, local origin and owner sign-in. Only a binding hash is stored in `~/.local/share/pi-roam-freehands/prxjai.voice.microphone/paired`. To authorize a new sign-in, close the call and run `node install-microphone.mjs --unpair` first. Use `node install-microphone.mjs --remove` to return to WebKit. Neither command changes macOS permissions.

Browsers and separate provider calls still use their own microphone prompts. Native input requires the Rust service, not MLX.

**Alternative: existing Apple Silicon setup.** Only if the Rust installation is absent, Freehands uses MLX Whisper large-v3-turbo on macOS with Apple Silicon. Use macOS 15+ with `uv` and Homebrew Python 3.12, not Apple language packs, Codex or a voice API. As the account running Pi, run these commands from the checkout root. The last command downloads the [MLX conversion](https://huggingface.co/mlx-community/whisper-large-v3-turbo/tree/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb) of [OpenAI Whisper](https://github.com/openai/whisper#license). Review its terms separately; Freehands does not redistribute the weights or Python packages.

```sh
uv venv --python /opt/homebrew/bin/python3.12 "$HOME/.local/share/pi-roam-freehands/whisper-v1"
uv pip install --only-binary=:all: --python "$HOME/.local/share/pi-roam-freehands/whisper-v1/bin/python" -r freehands/whisper-requirements.txt
"$HOME/.local/share/pi-roam-freehands/whisper-v1/bin/python" - <<'PY'
from pathlib import Path
from huggingface_hub import snapshot_download

snapshot_download(
    "mlx-community/whisper-large-v3-turbo",
    revision="a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb",
    allow_patterns=["weights.safetensors", "config.json"],
    cache_dir=Path.home() / ".cache/huggingface/hub",
)
PY
```

Check that `weights.safetensors` and `config.json` are in `~/.cache/huggingface/hub/models--mlx-community--whisper-large-v3-turbo/snapshots/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb/`. Freehands never downloads a model during use.

## Record a voice note

1. Click **Record** (microphone) and allow microphone access. Take pauses as needed. Silence does not stop recording.
2. Click **Stop** (circled square) or let recording stop automatically at **28 seconds**. The microphone turns off. A local **Voice.wav** attachment and duration appear inside the message box. The **×** on it discards the recording without uploading it.
3. Click **Voice.wav** to open the preview. Use **Play** to listen or replay. Check the local transcript and edit it in the preview. It must not be blank or start with `/`. **Editing the text does not change the recording.**
4. Choose **Send to Pi** to send the recording and reviewed transcript together as one message to the agent. The model reads the transcript, not the audio directly. Pi replies once in text. Freehands does not read the reply aloud.

Click outside the preview or press Escape in it to close it without losing edits. You can keep typing once the recording appears. The normal Send button sends your draft and other files, not the local voice note. To cancel, use **×** on the recording. Hiding the page, losing access or switching conversations discards the note.

## Talk to Pi

1. Click **Live** (waveform) once and grant microphone access when prompted. Listening starts without another button. Your typed draft stays intact.
2. Speak clearly for **less than 26 seconds** and pause to send. Freehands detects the language locally each turn. The Rust service estimates it from the transcript; short phrases can be ambiguous. This is not long-form dictation.
3. Pi answers in this thread. The microphone pauses while Pi works and Freehands reads the final reply aloud using an installed local voice for the detected language. **Listening resumes automatically.** Just speak again. **Mute** (microphone) pauses listening until you choose **Resume**. **Skip audio** (triangle and bar) ends playback early.
4. Type or choose **Back to text** (keyboard) to stop audio. This does not cancel submitted work. Check the thread before repeating a request.

**Didn’t hear Pi?** Check the output device, mute and volume. On macOS, Live checks for muted or zero-volume output at startup and playback. It never changes these settings. Before your next question, **Replay Pi’s reply** (speaker) repeats the last spoken answer without resending the request or running tools. If playback fails or a local voice is missing, the microphone stays paused. Retry with **Replay** or choose **Skip audio** to resume listening. After 90 seconds of silence or waiting for playback recovery, Live closes.

Live waits up to five minutes for a reply. New steps committed by Pi extend that wait, up to 30 minutes total. If the wait expires, follow the work in chat; it isn’t cancelled or sent again.

With Rust, a pause of about one second ends the turn. Decoding can begin during that pause; no partial text goes to Pi. While Live is active, Freehands asks the browser to keep the screen awake if supported. Mute or leave to release it. Switching conversations or hiding the page stops the session. It does not reconnect automatically.

A failure, such as a busy agent or a blocked microphone, shows above the icons until you click elsewhere or press Escape.

## Optional Live call

For a separate WebRTC service, right-click the **Live** icon in the message box, or focus it and press ↓, to open **Provider and model**. Choose a configured Codex or API model, then click **Start live call** and allow microphone access. Opening these choices alone does not start capture or contact the provider. Controls stay in the message box. Your Pi model does not change.

**The separate Live call never invokes the Pi agent.** Both sides appear as chat-only messages under your name, labelled **Live · Microphone** and **Live · Voice**. Everyone with access can read them. Captions remain after the call and may be included as recent chat context when someone next addresses Pi.

- You can interrupt a reply. The model follows your spoken language automatically each turn where supported.
- **Mute** releases the microphone but keeps the call and incoming audio open. **Resume** requests the microphone again. **End call** stops audio.
- Codex and Realtime send completed captions. Freehands groups Live API fragments by speaker after a short gap or at **End call**. Captions may contain errors. An interrupted call can lose unfinished speech. If saving fails, check the chat before repeating anything.

Hiding the page, switching conversations or losing access or connectivity stops capture. There is no automatic reconnect or fallback to another provider.

## Codex App Server

Install the official Codex CLI for the account running Pi. Freehands looks for `~/.local/bin/codex`, `/opt/homebrew/bin/codex`, then `/usr/local/bin/codex`. Run `codex login status` in a terminal. If needed, run `codex login` and sign in with ChatGPT. Never share sign-in links or account files.

Choose **Codex · ChatGPT voice (v3)**. This experimental WebRTC connection (tested with CLI 0.179.0) needs an eligible ChatGPT login, not an API key. Codex selects the voice. Availability depends on your account and CLI version.

**Pi approvals do not apply to Codex.** Freehands requests a temporary, read-only thread in an empty directory, disables several tools and refuses approval requests. This does not fully isolate Codex. It can inherit your settings, use its own tools and start agent turns. Check for work already started before repeating a request in Pi. If that risk is unacceptable, use a trusted independent API instead.

## Independent API

No Codex or ChatGPT login is required. API usage is billed separately from ChatGPT.

1. As the account running Pi, create `~/.config/pi-roam-freehands/providers.json` on the server. For a new file, run `umask 077`, then `mkdir -p ~/.config/pi-roam-freehands` and create an empty file in a private editor. Verify the regular file belongs to this account and has permissions **0600 before adding an API key** (`chmod 600 ~/.config/pi-roam-freehands/providers.json`). Both directories below home must belong to this account and not be writable by others. No symlinks.
2. Keep one profile per choice. Replace placeholders privately. The second example requires a compatible local server you already run.

```json
{
  "profiles": [
    {
      "id": "openai-live",
      "protocol": "live",
      "baseUrl": "https://api.openai.com/v1",
      "model": "gpt-live-1.2",
      "apiKey": "REPLACE_IN_PRIVATE_FILE"
    },
    {
      "id": "other-voice",
      "protocol": "realtime",
      "baseUrl": "http://127.0.0.1:8080/v1",
      "model": "local/voice",
      "transcriptionModel": "local/captions",
      "voice": "marin"
    }
  ]
}
```

3. Use unique lowercase IDs starting with a letter; digits and single internal hyphens are allowed. `codex` is reserved. Use a trusted HTTPS base URL without credentials, query, fragment or redirects. Supply the key without `Bearer`. Only explicit loopback addresses can use HTTP or omit a key.
4. Save and reopen **Provider and model**. One invalid entry disables all file profiles (maximum 32 profiles, 64 KiB). End the call before changing a profile. Remove unused profiles and revoke their keys at the provider.

- [Live WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live): `live` uses JSON at `/live/sessions` under the base URL. Default model: `gpt-live-1.2`. Freehands requests `store: false`; this does not guarantee zero retention.
- [Realtime WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=realtime): `realtime` requires a model, multipart SDP at `/realtime/calls`, server voice detection and interruption. Only this protocol accepts `transcriptionModel` (default `gpt-transcribe`) and `voice` (default `marin`). Text-only or WebSocket-only endpoints are incompatible.

## Privacy & Security

**Record and Talk to Pi:** Speech recognition is local. Sent text follows Pi’s normal storage, visibility and model-provider rules. Local transcription does not mean the agent runs locally.

**Voice notes:** Only **Send to Pi** uploads the original recording (16 kHz mono WAV) as an attachment through Pi’s built-in `pi.files`. The file is stored as a normal session upload on the conversation’s machine, which may be remote. Access depends on Pi permissions. **The file can remain even if the message fails.**

**Optional Live call:** The Pi server negotiates the connection and keeps API keys out of the browser. Keep keys out of chat, logs, synced folders and plugin files. Freehands does not send the Pi conversation to the Live provider. WebRTC sends audio and events to the chosen service, which may receive network details, speech and transcripts. Even a local endpoint may forward audio. Provider retention policies and charges can apply until the call ends, including while muted. Pi approvals do not cover Codex.

Freehands does not approve work.

## Troubleshooting

- **No microphone icon in the message box:** check plugin status, local owner access and conversation permissions. Dimmed icons say why when you hover them.
- **No sound or speech:** check the service installation and file permissions (or the Python environment and cache for Whisper), browser permissions, input device, installed voices and volume. Check **System Settings → Privacy & Security → Microphone** for the app or browser.
- **Optional Live call unavailable:** end any other call. Check WebRTC, Codex CLI location and login, or API file permissions, base URL, model availability and quota. Reopen **Provider and model** after changes.

## Install or update

With Pi Roam 1.12.x running, use Git and the CLI on Pi’s machine as its owner:

```sh
pi-roam plugin install https://github.com/PRJXAI/pi-roam-freehands@v1.6.0
```

Review the prompt. Remove any existing folder source first: Pi cannot load two plugins with the same name. Check that `pi-roam plugin list` shows `mauromedda.freehands` loaded. No npm install is needed. For Record and Talk to Pi, also complete **Required setup**. Plugin installation does not download the recognition model.

This command pins version 1.6.0. To change tags, close calls, run `pi-roam plugin remove https://github.com/PRJXAI/pi-roam-freehands` and install the new tag. Without a tag, follow the default branch with `pi-roam plugin update https://github.com/PRJXAI/pi-roam-freehands`. Removal leaves models, uploaded files and microphone permissions in place.

Original Freehands code is [MIT licensed](https://github.com/PRJXAI/pi-roam-freehands/blob/v1.6.0/LICENSE). [Third-party components](https://github.com/PRJXAI/pi-roam-freehands/blob/v1.6.0/speech/THIRD-PARTY-NOTICES.md) keep their own terms.
