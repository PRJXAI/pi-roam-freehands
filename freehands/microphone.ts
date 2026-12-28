export const MAX_SECONDS = 28;
export type Meter = (level: number, seconds: number) => void;

// Keep partial input samples between callbacks, including at 44.1 kHz.
// A pause (not a packet boundary) starts a fresh resampler.
function resampler() {
	let phase = 0;
	let sum = 0;
	let count = 0;
	return (input: Float32Array, rate: number, output: DataView, length = 0) => {
		let energy = 0;
		for (const v of input) {
			sum += v;
			count++;
			energy += v * v;
			phase += 16000;
			if (phase < rate) continue;
			phase -= rate;
			if (length * 2 === output.byteLength) return { length, energy, overflow: true };
			output.setInt16(length++ * 2, Math.round(Math.max(-1, Math.min(1, sum / count)) * 32767), true);
			sum = count = 0;
		}
		return { length, energy, overflow: false };
	};
}

// Legacy endpoints are measured in samples, not timers: a blocked or suspended
// audio source is never treated as a pause. Keep the start of quiet syllables.
export function utterance(manual = false, meter?: Meter) {
	const pcm = new Int16Array(MAX_SECONDS * 16000);
	const output = new DataView(pcm.buffer);
	let length = 0;
	let quiet = 0;
	let started = false;
	let convert = resampler();
	function reset() {
		length = quiet = 0;
		started = false;
		convert = resampler();
	}
	function take() {
		const bytes = new Uint8Array(pcm.slice(0, length).buffer);
		reset();
		return bytes;
	}
	function push(input: Float32Array, rate: number) {
		const before = length;
		const block = convert(input, rate, output, length);
		length = block.length;
		if (block.overflow) return manual ? take() : ("long" as const);
		meter?.(Math.sqrt(block.energy / input.length), length / 16000);
		// In Record mode retain every pause and stop only for review.
		if (manual) return length === pcm.length ? take() : "quiet";
		if (block.energy > input.length * 0.00009) {
			started = true;
			quiet = 0;
		} else if (started) {
			quiet += length - before;
			if (quiet >= 22400) return take();
		} else if (length > 6400) {
			pcm.copyWithin(0, length - 6400, length);
			length = 6400;
		}
		return started ? "sound" : "quiet";
	}
	return { push, reset, take };
}

export type MicError = "callCapture" | "long" | "quiet";
export function microphone(
	onAudio: (data: Uint8Array) => void,
	onSound: () => void,
	onFail: (error: MicError) => void,
	manual: boolean,
	meter: Meter,
) {
	const audio = new AudioContext();
	let closed = false;
	let track: MediaStreamTrack | undefined;
	let source: MediaStreamAudioSourceNode | undefined;
	let node: ScriptProcessorNode | undefined;
	let watchdog: ReturnType<typeof setTimeout>;
	let silence: ReturnType<typeof setTimeout>;
	let input: ReturnType<typeof utterance> | undefined;
	let stream: ((pcm: Uint8Array) => void) | undefined;
	const unlocked = audio.resume().catch(() => {
		if (!closed) onFail("callCapture");
	});
	function pause() {
		if (track) track.enabled = false;
		clearTimeout(watchdog);
		clearTimeout(silence);
		if (!node) return false;
		node.onaudioprocess = null;
		node.disconnect();
		source?.disconnect();
		node = undefined;
		input?.reset();
		return true;
	}
	function close() {
		if (closed) return;
		closed = true;
		pause();
		track?.stop();
		void audio.close().catch(() => {});
	}
	function resume() {
		if (closed || node) return;
		if (document.hidden || !source || track?.readyState !== "live" || track.muted) return onFail("callCapture");
		try {
			// Pi's CSP disallows blob worklets. This node outputs silence. Renew it
			// after a pause so no queued callback can cross into the next turn.
			// Use the smallest power of two covering 20 ms for streaming.
			const size = stream ? 2 ** Math.ceil(Math.log2(audio.sampleRate * 0.02)) : 4096;
			const current = audio.createScriptProcessor(size, 1, 1);
			node = current;
			const frames = stream && {
				convert: resampler(),
				output: new DataView(new ArrayBuffer(size * 2)),
				samples: 0,
				send: stream,
			};
			current.onaudioprocess = ({ inputBuffer: buffer }) => {
				if (current !== node || document.hidden || closed) return;
				clearTimeout(watchdog);
				watchdog = setTimeout(() => onFail("callCapture"), 3000);
				const data = buffer.getChannelData(0);
				if (frames) {
					// Rust owns speech detection. Send even very quiet and silent frames.
					const block = frames.convert(data, buffer.sampleRate, frames.output);
					if (block.overflow) return onFail("callCapture");
					frames.samples += block.length;
					meter(Math.sqrt(block.energy / data.length), frames.samples / 16000);
					// The feed queue copies this scratch view synchronously.
					if (block.length) frames.send(new Uint8Array(frames.output.buffer, 0, block.length * 2));
					return;
				}
				const part = input!.push(data, buffer.sampleRate);
				if (part === "long") return onFail("long");
				if (part === "sound") return onSound();
				if (part === "quiet") return;
				pause();
				onAudio(part);
			};
			source.connect(current);
			current.connect(audio.destination);
			track.enabled = true;
			watchdog = setTimeout(() => onFail("callCapture"), 5000);
			silence = setTimeout(() => onFail("quiet"), 90000);
		} catch {
			onFail("callCapture");
		}
	}
	async function start(onChunk?: (pcm: Uint8Array) => void) {
		if (closed) return;
		stream = manual ? undefined : onChunk;
		if (!stream) input = utterance(manual, meter);
		watchdog = setTimeout(() => onFail("callCapture"), 30000);
		try {
			const media = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
				video: false,
			});
			const [first] = media.getAudioTracks();
			for (const t of media.getTracks()) if (closed || first !== t) t.stop();
			if (closed) return;
			track = first;
			if (!track || audio.sampleRate < 16000) return onFail("callCapture");
			track.enabled = false;
			// Some WebKit devices report temporary mute while disabled for
			// playback. Resume still requires a live, unmuted track.
			track.onmute = () => {
				if (!closed && track?.enabled) onFail("callCapture");
			};
			track.onended = () => {
				if (!closed) onFail("callCapture");
			};
			await unlocked;
			if (closed) return;
			source = audio.createMediaStreamSource(media);
			clearTimeout(watchdog);
			resume();
		} catch {
			if (!closed) onFail("callCapture");
		}
	}
	function finish() {
		if (!manual || !node || !input) return;
		const pcm = input.take();
		pause();
		onAudio(pcm);
	}
	return { start, close, pause, resume, finish };
}
