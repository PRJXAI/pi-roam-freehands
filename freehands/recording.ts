// The same immutable 16 kHz mono samples feed local recognition, playback and the attachment.
export type Recording = { pcm: Uint8Array; transcript: string };

export const VOICE_FILE = "Voice.wav";

export function waveFile(pcm: Uint8Array) {
	const header = new DataView(new ArrayBuffer(44));
	header.setUint32(0, 0x52494646); // RIFF
	header.setUint32(4, 36 + pcm.length, true);
	header.setUint32(8, 0x57415645); // WAVE
	header.setUint32(12, 0x666d7420); // fmt
	header.setUint32(16, 16, true);
	header.setUint16(20, 1, true);
	header.setUint16(22, 1, true);
	header.setUint32(24, 16000, true);
	header.setUint32(28, 32000, true);
	header.setUint16(32, 2, true);
	header.setUint16(34, 16, true);
	header.setUint32(36, 0x64617461); // data
	header.setUint32(40, pcm.length, true);
	return new File([header, pcm.slice()], VOICE_FILE, { type: "audio/wav" });
}

// No blob URLs, network fetch, or second microphone.
export function preview(pcm: Uint8Array, ended: (ok: boolean) => void) {
	const audio = new AudioContext();
	let closed = false;
	function close() {
		closed = true;
		void audio.close().catch(() => {});
	}
	async function start() {
		await audio.resume();
		if (closed) return;
		const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
		const buffer = audio.createBuffer(1, samples.length, 16000);
		buffer.copyToChannel(
			Float32Array.from(samples, (x) => x / 32768),
			0,
		);
		const source = audio.createBufferSource();
		source.buffer = buffer;
		source.connect(audio.destination);
		source.onended = () => {
			if (!closed) ended(true);
		};
		source.start();
	}
	void start().catch(() => {
		if (!closed) ended(false);
	});
	return close;
}
