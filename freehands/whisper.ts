import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const snapshot =
	".cache/huggingface/hub/models--mlx-community--whisper-large-v3-turbo/snapshots/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb";
type Transcript = { language: string; text: string };

// One window per utterance. Do not feed previous transcripts into the next
// detection. Decode existing local weights only; never load a pickled model.
const program = `
import os, sys, struct
import mlx.core as mx
import mlx_whisper as whisper
import numpy as np
import webrtcvad

model = whisper.load_models.load_model(os.environ["MODEL"], dtype=mx.float16)

def recognize(pcm):
    vad = webrtcvad.Vad(2)
    if sum(vad.is_speech(pcm[i:i+640], 16000) for i in range(0, len(pcm)-639, 640)) < 10:
        return "-"
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    mel = whisper.audio.log_mel_spectrogram(whisper.audio.pad_or_trim(mx.array(audio)), n_mels=128)
    result = model.decode(mel, without_timestamps=True, language=None, task="transcribe")
    text = " ".join(result.text.split())
    if (not text or len(result.tokens) >= 224 or not result.no_speech_prob < 0.6
        or not result.avg_logprob > -0.85 or not result.compression_ratio < 2.4):
        return "?"
    return result.language + " " + text

data = sys.stdin.buffer
print("ready", flush=True)
while header := data.read(4):
    count, = struct.unpack("<I", header)
    if not (0 < count <= 896000 and count % 2 == 0):
        break
    pcm = data.read(count)
    if len(pcm) != count:
        break
    print(recognize(pcm), flush=True)
    del pcm
`;

// One ephemeral process per active local call. Only one outstanding inference;
// no audio on disk, in process arguments, logs or shared Pi state.
export function localSpeech(signal: AbortSignal, ended: () => void) {
	const home = homedir();
	const python = join(home, ".local/share/pi-roam-freehands/whisper-v1/bin/python");
	const model = join(home, snapshot);
	if (
		signal.aborted ||
		process.platform !== "darwin" ||
		process.arch !== "arm64" ||
		!existsSync(python) ||
		!existsSync(join(model, "config.json")) ||
		!existsSync(join(model, "weights.safetensors"))
	)
		return;
	const proc = spawn(python, ["-I", "-u", "-c", program], {
		cwd: home,
		stdio: ["pipe", "pipe", "ignore"],
		env: {
			PATH: "/usr/bin:/bin",
			HOME: home,
			TMPDIR: process.env.TMPDIR,
			MODEL: model,
			HF_HUB_OFFLINE: "1",
			HF_HUB_DISABLE_TELEMETRY: "1",
			PYTHONIOENCODING: "utf-8",
		},
	});
	const ready = Promise.withResolvers<boolean>();
	let open = false;
	let closed = false;
	let pending: ((value: Transcript | null) => void) | undefined;
	function close() {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", close);
		ready.resolve(false);
		pending?.(null);
		pending = undefined;
		proc.stdin.destroy();
		proc.kill();
		setTimeout(() => proc.kill("SIGKILL"), 1500).unref();
		ended();
	}
	signal.addEventListener("abort", close, { once: true });
	proc.once("error", close);
	proc.once("close", close);
	proc.stdin.once("error", close);
	proc.stdout.once("error", close);
	createInterface({ input: proc.stdout })
		.once("error", close)
		.on("line", (line) => {
			if (!open && line === "ready") {
				open = true;
				return ready.resolve(true);
			}
			if (!pending || line.length > 4096) return close();
			const finish = pending;
			pending = undefined;
			if (line === "-" || line === "?") return finish({ language: line, text: "" });
			if (!/^[a-z]{2,3} .+/u.test(line)) {
				finish(null);
				return close();
			}
			const at = line.indexOf(" ");
			finish({ language: line.slice(0, at), text: line.slice(at + 1) });
		});
	return {
		ready: ready.promise,
		async decode(pcm: Uint8Array) {
			if (!open || closed || pending || pcm.length < 640 || pcm.length % 2 || pcm.length > 896000) return null;
			const header = Buffer.alloc(4);
			header.writeUInt32LE(pcm.length);
			const deadline = setTimeout(close, 30000);
			try {
				return await new Promise<Transcript | null>((resolve) => {
					pending = resolve;
					proc.stdin.write(header);
					proc.stdin.write(pcm);
				});
			} finally {
				clearTimeout(deadline);
			}
		},
	};
}
