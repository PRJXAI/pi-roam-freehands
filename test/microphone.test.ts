import assert from "node:assert/strict";
import { it } from "node:test";
import { utterance } from "../freehands/microphone.ts";
import { waveFile } from "../freehands/recording.ts";

it("emits one 16 kHz window on a pause, keeps quiet leading audio and never emits silence", () => {
	const input = utterance();
	const noise = new Float32Array(4800).fill(0.1);
	const quiet = new Float32Array(4800);
	for (let i = 0; i < 30; i++) assert.equal(input.push(quiet, 48000), "quiet");
	assert.equal(input.push(noise, 48000), "sound");
	for (let i = 0; i < 8; i++) assert.equal(input.push(quiet, 48000), "sound");
	assert.equal(input.push(noise, 48000), "sound");
	for (let i = 0; i < 13; i++) assert.equal(input.push(quiet, 48000), "sound");
	const block = input.push(quiet, 48000);
	assert.ok(block instanceof Uint8Array);
	assert.equal(block.length, (6400 + 16000 + 22400) * 2);
	assert.equal(new Int16Array(block.buffer)[6400], 3277);
	for (let i = 0; i < 10; i++) assert.equal(input.push(quiet, 48000), "quiet");
});
it("never guesses an endpoint at the window boundary and discards interrupted speech", () => {
	const input = utterance();
	const sound = new Float32Array(4410).fill(0.2);
	for (let i = 0; i < 280; i++) assert.equal(input.push(sound, 44100), "sound");
	assert.equal(input.push(sound, 44100), "long");
	input.reset();
	input.push(sound, 44100);
	input.reset();
	for (let i = 0; i < 20; i++) assert.equal(input.push(new Float32Array(4410), 44100), "quiet");
});

it("Record keeps leading and internal silence until Stop; preview and WAV use identical samples", async () => {
	const samples: number[] = [];
	const note = utterance(true, (rms) => samples.push(rms));
	const second = new Float32Array(48000);
	for (const amp of [0, 0.5, 0, 0, -0.5]) assert.equal(note.push(second.fill(amp), 48000), "quiet");
	assert.deepEqual(samples, [0, 0.5, 0, 0, 0.5]);
	const data = note.take();
	assert.equal(data.length, 5 * 32000);
	assert.equal(note.take().length, 0);
	const file = waveFile(data);
	assert.equal(file.type, "audio/wav");
	const wav = Buffer.from(await file.arrayBuffer());
	assert.equal(wav.toString("ascii", 0, 4), "RIFF");
	assert.equal(wav.readUInt32LE(4), wav.length - 8);
	assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
	assert.equal(wav.readUInt16LE(20), 1);
	assert.equal(wav.readUInt16LE(22), 1);
	assert.equal(wav.readUInt32LE(24), 16000);
	assert.equal(wav.readUInt32LE(28), 32000);
	assert.equal(wav.readUInt16LE(32), 2);
	assert.equal(wav.readUInt16LE(34), 16);
	assert.equal(wav.toString("ascii", 36, 40), "data");
	assert.equal(wav.readUInt32LE(40), data.length);
	assert.ok(wav.subarray(44).equals(data));
	assert.equal(wav.readInt16LE(44 + 32000), 16384);
	assert.equal(wav.readInt16LE(44 + 4 * 32000), -16383);
});
it("Record stops once at exactly 28 seconds for review, including a partial final block", () => {
	for (const extra of [0, 2000]) {
		const note = utterance(true);
		const captured = note.push(new Float32Array(44100 * 28 + extra).fill(0.1), 44100);
		assert.ok(captured instanceof Uint8Array);
		assert.equal(captured.length, 896000);
		assert.equal(note.take().length, 0);
	}
});
