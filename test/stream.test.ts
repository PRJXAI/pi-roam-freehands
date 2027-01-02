// Exercise the real session and microphone callbacks with in-memory audio,
// deferred RPC replies and a local voice. No server, devices or user drafts.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { AssistantEntry, BACKGROUND_CONTEXT, uuidv7 } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import type { Input, Recognition } from "../freehands/calls.ts";
import { utterance } from "../freehands/microphone.ts";
import type { Recording } from "../freehands/recording.ts";
import { type SessionOptions, sessionCall } from "../freehands/session.ts";

const person = ids.person("owner");
const final = { state: "final", language: "it", text: "Mi senti?" } as const;
function view(entries: unknown[] = [], docs = {}) {
	return { conversation: { id: 1 }, entries, docs } as unknown as ConversationView;
}

function exchange() {
	return view([
		{
			id: 1,
			conversationId: 1,
			kind: INPUT_ENTRY,
			data: { author: { kind: "person", person } },
			model: [
				{
					role: "user",
					content: [
						{ type: "text", text: "sender" },
						{ type: "text", text: final.text },
					],
				},
			],
		},
		{
			id: 2,
			conversationId: 1,
			kind: AssistantEntry.kind,
			model: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Ti sento." }] }],
		},
	]);
}

type Reply = Recognition | null;
async function browser(
	t: TestContext,
	{
		backend = "rust",
		mac,
		record = false,
		rate = 48000,
		answer = () => ({ state: "quiet" }),
	}: {
		backend?: "rust" | "ready";
		mac?: SessionOptions["engine"]["capture"];
		record?: boolean;
		rate?: number;
		answer?: (n: number) => Reply | Promise<Reply>;
	} = {},
) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const id = uuidv7();
	const track = {
		enabled: false,
		muted: false,
		onmute: undefined as (() => void) | undefined,
		readyState: "live",
		stop() {
			this.readyState = "ended";
		},
	};
	const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
	let block = 0;
	let processor: { onaudioprocess?: (event: unknown) => void };
	const spoken: SpeechSynthesisUtterance[] = [];
	class AudioContext {
		sampleRate = rate;
		async resume() {}
		async close() {}
		createMediaStreamSource() {
			return { connect() {}, disconnect() {} };
		}
		createScriptProcessor(size: number, inputs: number, outputs: number) {
			assert.deepEqual([inputs, outputs], [1, 1]);
			block = size;
			const node = { connect() {}, disconnect() {}, onaudioprocess: undefined };
			processor = node;
			return node;
		}
	}
	class SpeechSynthesisUtteranceMock {
		text: string;
		constructor(text: string) {
			this.text = text;
		}
	}
	const speechSynthesis = {
		getVoices: () => [{ localService: true, lang: "it-IT" }],
		speak: (piece: SpeechSynthesisUtterance) => spoken.push(piece),
		cancel() {},
	};
	Object.assign(globalThis, {
		AudioContext,
		document: { hidden: false, hasFocus: () => true },
		SpeechSynthesisUtterance: SpeechSynthesisUtteranceMock,
		window: {
			addEventListener() {},
			speechSynthesis,
			SpeechSynthesisUtterance: SpeechSynthesisUtteranceMock,
			setTimeout,
			clearTimeout,
		},
	});
	Object.assign(navigator, { mediaDevices: { getUserMedia: async () => stream } });
	t.after(() => {
		Reflect.deleteProperty(navigator, "mediaDevices");
		for (const key of ["AudioContext", "document", "SpeechSynthesisUtterance", "window"])
			Reflect.deleteProperty(globalThis, key);
	});
	const feeds: Uint8Array[] = [];
	const decodes: Uint8Array[] = [];
	const submits: Parameters<SessionOptions["sender"]["submit"]>[0][] = [];
	const reviews: Recording[] = [];
	const phases: string[] = [];
	const failures: string[] = [];
	const invoke: SessionOptions["invoke"] = async (call) => ({ kind: "done", value: await call(BACKGROUND_CONTEXT) });
	const engine: Pick<SessionOptions["engine"], "listen" | "feed" | "transcribe" | "capture" | "authorize"> = {
		listen: async () => (mac ? { pair: "" } : backend),
		capture: mac ?? (async () => null),
		authorize: async () => !!mac,
		feed: async ({ id: key, pcm }) => {
			assert.equal(key, id);
			feeds.push(pcm);
			return answer(feeds.length);
		},
		transcribe: async ({ pcm }) => {
			decodes.push(pcm);
			return { text: final.text, language: final.language };
		},
	};
	const sender: Pick<SessionOptions["sender"], "submit"> = {
		async submit(request) {
			assert.equal(track.enabled, false);
			submits.push(request);
			return null;
		},
	};
	let allowed = true;
	const call = sessionCall({
		id,
		person,
		view: view(),
		mac: mac ? () => {} : undefined,
		engine: engine as SessionOptions["engine"],
		sender: sender as SessionOptions["sender"],
		invoke,
		submit: invoke,
		ready() {},
		meter() {},
		review: record ? (clip) => reviews.push(clip) : undefined,
		allowed: () => allowed,
		set: (phase) => phases.push(phase),
		fail(reason) {
			failures.push(reason);
			call.close();
		},
	});
	t.after(call.close);
	await flush();
	assert.equal(track.enabled, !mac);
	function capture() {
		const deliver = processor.onaudioprocess!;
		return (data = new Float32Array(block).fill(0.5)) =>
			deliver({ inputBuffer: { sampleRate: rate, getChannelData: () => data } });
	}
	return {
		call,
		block,
		capture,
		track,
		feeds,
		decodes,
		submits,
		spoken,
		speechSynthesis,
		phases,
		reviews,
		failures,
		type() {
			allowed = false;
		},
	};
}

it("serializes feeds, coalesces backlog up to 32768 bytes and preserves every 44.1 kHz boundary and silence", async (t) => {
	const first = Promise.withResolvers<Reply>();
	const b = await browser(t, { rate: 44100, answer: (n) => (n === 1 ? first.promise : { state: "quiet" }) });
	assert.equal(b.block, 1024);
	const data = new Float32Array(b.block * 100);
	for (let i = 0; i < b.block * 20; i++) data[i] = ((i % 41) - 20) / 16;
	const push = b.capture();
	for (let i = 0; i < data.length; i += b.block) push(data.subarray(i, i + b.block));
	assert.equal(b.feeds.length, 1);
	assert.equal(b.track.enabled, true);
	first.resolve({ state: "hearing" });
	await flush();
	const reference = utterance(true);
	reference.push(data, 44100);
	const expected = reference.take();
	const start = 2 * Math.floor((b.block * 16000) / 44100);
	assert.deepEqual(
		b.feeds.map((pcm) => pcm.length),
		[start, 32768, 32768, expected.length - start - 65536],
	);
	assert.ok(Buffer.concat(b.feeds).equals(expected));
	assert.deepEqual([...b.feeds[0].subarray(0, 2)], [1, 128]);
	assert.deepEqual(b.phases, ["listening", "hearing"]);
	assert.deepEqual([b.decodes, b.submits, b.failures], [[], [], []]);
});

it("fails closed instead of silently dropping audio when the decoder stalls beyond the bounded backlog", async (t) => {
	const first = Promise.withResolvers<Reply>();
	const b = await browser(t, { answer: () => first.promise });
	const push = b.capture();
	for (let i = 0; i < 200; i++) push();
	assert.deepEqual(b.failures, ["callCapture"]);
	assert.equal(b.track.readyState, "ended");
	first.resolve(final);
	await flush();
	assert.equal(b.feeds.length, 1);
	assert.deepEqual(b.submits, []);
});

it("only a final sends; drops pending audio and stays paused through the matching local-language reply", async (t) => {
	const result = Promise.withResolvers<Reply>();
	const b = await browser(t, {
		answer: (n) => (n === 1 ? { state: "hearing" } : n === 2 ? { state: "unclear" } : result.promise),
	});
	const push = b.capture();
	push();
	await flush();
	push();
	await flush();
	assert.deepEqual(b.phases, ["listening", "hearing", "unclear"]);
	push();
	push();
	assert.equal(b.submits.length, 0);
	result.resolve(final);
	await flush();
	push();
	b.call.resume();
	assert.equal(b.track.enabled, false);
	assert.equal(b.feeds.length, 3);
	assert.equal(b.phases.at(-1), "waiting");
	assert.equal(b.submits.length, 1);
	const { requestId, ...sent } = b.submits[0];
	assert.equal(requestId?.length, 36);
	assert.deepEqual(sent, { parts: [final.text], to: "agent", whenBusy: "followUp" });
	b.call.update(exchange());
	assert.equal(b.phases.at(-1), "speaking");
	b.track.onmute!(); // transient mute while capture is deliberately disabled
	assert.deepEqual(
		b.spoken.map(({ text, lang }) => [text, lang]),
		[["Ti sento.", "it-IT"]],
	);
	b.call.resume();
	push();
	assert.equal(b.track.enabled, false);
	b.spoken[0].onend!(new Event("end") as SpeechSynthesisEvent);
	t.mock.timers.tick(0);
	assert.equal(b.track.enabled, false);
	t.mock.timers.tick(350);
	assert.equal(b.track.enabled, true);
	push(); // stale processor, even though a new one is active
	assert.equal(b.feeds.length, 3);
	assert.deepEqual(b.failures, []);
});

it("mute cancels unsent samples and a late final; even immediate Resume waits for serialized reset", async (t) => {
	const first = Promise.withResolvers<Reply>();
	const reset = Promise.withResolvers<Reply>();
	const b = await browser(t, {
		answer: (n) => (n === 1 ? first.promise : n === 2 ? reset.promise : { state: "hearing" }),
	});
	const stale = b.capture();
	stale();
	stale();
	b.call.mute();
	stale();
	b.call.resume();
	assert.equal(b.track.enabled, false);
	assert.equal(b.feeds.length, 1);
	first.resolve(final);
	await flush();
	assert.equal(b.track.enabled, false);
	assert.deepEqual(
		b.feeds.map((pcm) => pcm.length),
		[682, 0],
	);
	reset.resolve({ state: "reset" });
	await flush();
	assert.equal(b.track.enabled, true);
	stale();
	b.capture()(new Float32Array(b.block).fill(-0.5));
	await flush();
	assert.deepEqual(
		b.feeds.map((pcm) => pcm.length),
		[682, 0, 682],
	);
	assert.deepEqual([...b.feeds[2].subarray(0, 2)], [1, 192]);
	assert.deepEqual(b.phases, ["listening", "muted", "listening", "hearing"]);
	assert.deepEqual([b.submits, b.failures], [[], []]);
});

it("a reset acknowledgement never unmutes by itself; a denied wake lock is harmless and a late one is released", async (t) => {
	const late = Promise.withResolvers<{ release: () => Promise<void> }>();
	const release = t.mock.fn(async () => {});
	const request = t.mock.fn(async (_kind: string) => late.promise);
	Object.assign(navigator, { wakeLock: { request } });
	t.after(() => {
		Reflect.deleteProperty(navigator, "wakeLock");
	});
	const b = await browser(t, { answer: () => ({ state: "reset" }) });
	assert.deepEqual(request.mock.calls[0].arguments, ["screen"]);
	b.call.mute();
	late.resolve({ release });
	await flush();
	assert.equal(release.mock.callCount(), 1);
	assert.deepEqual(b.feeds, [new Uint8Array()]);
	assert.equal(b.track.enabled, false);
	request.mock.mockImplementation(async () => {
		throw new Error("denied");
	});
	b.call.resume();
	await flush();
	assert.equal(request.mock.callCount(), 2);
	assert.equal(b.track.enabled, true);
	assert.deepEqual(b.failures, []);
});

it("a non-reset response to mute cannot submit or resume capture", async (t) => {
	const b = await browser(t, { answer: () => final });
	b.call.mute();
	b.call.resume();
	await flush();
	assert.deepEqual(b.feeds, [new Uint8Array()]);
	assert.deepEqual(b.failures, ["localMissing"]);
	assert.equal(b.track.readyState, "ended");
	assert.equal(b.submits.length, 0);
});

it("an intervening agent run blocks the final transcript", async (t) => {
	const b = await browser(t, { answer: () => final });
	b.capture()();
	b.call.update(view([], { "pi.live": { run: {} } }));
	await flush();
	assert.deepEqual(b.failures, ["waitAgent"]);
	assert.equal(b.submits.length, 0);
});

for (const action of ["stop", "type"] as const)
	it(`${action} suppresses queued frames and late final callbacks`, async (t) => {
		const pending = Promise.withResolvers<Reply>();
		const b = await browser(t, { answer: () => pending.promise });
		const push = b.capture();
		push();
		push();
		if (action === "stop") b.call.close();
		else b.type();
		pending.resolve(final);
		await flush();
		push();
		assert.equal(b.feeds.length, 1);
		assert.deepEqual([b.submits, b.failures], [[], []]);
	});

for (const [result, reason] of [
	[null, "localMissing"],
	[{ state: "reset" }, "localMissing"],
	[{ state: "long" }, "long"],
	[{ ...final, text: " /command" }, "notSent"],
	[{ ...final, language: "?" }, "notSent"],
] as const)
	it(`rejects ${JSON.stringify(result)} without submitting`, async (t) => {
		const b = await browser(t, { answer: () => result });
		b.capture()();
		await flush();
		assert.deepEqual(b.failures, [reason]);
		assert.equal(b.track.readyState, "ended");
		assert.deepEqual(b.submits, []);
	});

for (const backend of ["rust", "ready"] as const)
	it(`Record (${backend}) never feeds; Stop transcribes one complete clip for review`, async (t) => {
		const b = await browser(t, { backend, record: true });
		const push = b.capture();
		push();
		for (let i = 0; i < 20; i++) push(new Float32Array(b.block));
		assert.deepEqual([b.feeds, b.decodes, b.reviews], [[], [], []]);
		b.call.finish();
		b.call.finish();
		await flush();
		assert.equal(b.track.readyState, "ended");
		assert.equal(b.decodes.length, 1);
		assert.equal(b.decodes[0].length, Math.floor((21 * b.block) / 3) * 2);
		assert.deepEqual(b.reviews, [{ pcm: b.decodes[0], transcript: final.text }]);
		assert.deepEqual([b.feeds, b.submits, b.failures], [[], [], []]);
	});

it("ready Live keeps the legacy pause detector and one-shot transcription", async (t) => {
	const b = await browser(t, { backend: "ready" });
	const push = b.capture();
	push();
	for (let i = 0; i < 16; i++) push(new Float32Array(b.block));
	assert.deepEqual(b.decodes, []);
	push(new Float32Array(b.block));
	await flush();
	assert.equal(b.decodes.length, 1);
	assert.equal(b.submits.length, 1);
	assert.deepEqual(b.phases, ["listening", "hearing", "transcribing", "waiting"]);
	assert.deepEqual([b.feeds, b.failures], [[], []]);
});

it("waits for the local voice list, never selecting a remote voice; closing cancels the wait", async (t) => {
	const b = await browser(t, { answer: () => final });
	const voices = t.mock.method(b.speechSynthesis, "getVoices", () => [{ localService: false, lang: "it-IT" }]);
	b.capture()();
	await flush();
	b.call.update(exchange());
	t.mock.timers.tick(100);
	assert.equal(b.track.enabled, false);
	assert.equal(b.spoken.length, 0);
	voices.mock.mockImplementation(() => [{ localService: true, lang: "it-IT" }]);
	t.mock.timers.tick(100);
	assert.equal(b.spoken.length, 1);
	b.spoken[0].onerror!(new Event("error") as SpeechSynthesisErrorEvent);
	voices.mock.mockImplementation(() => []);
	b.call.replay();
	b.call.close();
	t.mock.timers.tick(5000);
	assert.equal(b.spoken.length, 1);
	assert.equal(b.track.readyState, "ended");
});
it("voice failure keeps the same Live lease. Retry and Skip never submit another input", async (t) => {
	const b = await browser(t, { answer: () => final });
	b.capture()();
	await flush();
	b.call.update(exchange());
	b.spoken[0].onerror!(new Event("error") as SpeechSynthesisErrorEvent);
	assert.equal(b.phases.at(-1), "playback");
	assert.equal(b.track.enabled, false);
	assert.equal(b.track.readyState, "live");
	assert.deepEqual(b.failures, []);
	b.call.replay();
	b.call.replay();
	assert.equal(b.spoken.length, 2);
	assert.equal(b.spoken[1].text, "Ti sento.");
	b.spoken[1].onerror!(new Event("error") as SpeechSynthesisErrorEvent);
	b.call.skip();
	assert.equal(b.phases.at(-1), "listening");
	assert.equal(b.track.enabled, true);
	assert.equal(b.submits.length, 1);
});
it("replay invalidates an in-flight turn and waits for reset as well as playback", async (t) => {
	const late = Promise.withResolvers<Reply>(),
		reset = Promise.withResolvers<Reply>();
	const b = await browser(t, { answer: (n) => (n === 1 ? final : n === 2 ? late.promise : reset.promise) });
	b.capture()();
	await flush();
	b.call.update(exchange());
	function end(i: number) {
		b.spoken[i].onend!(new Event("end") as SpeechSynthesisEvent);
		t.mock.timers.tick(0);
		t.mock.timers.tick(350);
	}
	end(0);
	b.capture()();
	b.call.replay();
	assert.equal(b.track.enabled, false);
	assert.equal(b.spoken.length, 2);
	late.resolve(final);
	await flush();
	assert.equal(b.feeds.at(-1)?.length, 0);
	end(1);
	assert.equal(b.track.enabled, false);
	reset.resolve({ state: "reset" });
	await flush();
	assert.equal(b.track.enabled, true);
	assert.equal(b.submits.length, 1);
	assert.deepEqual(b.failures, []);
});

it("waits for long tool runs with committed progress, not repeated live renders", async (t) => {
	const b = await browser(t, { answer: () => final });
	b.capture()();
	await flush();
	const [input, answer] = exchange().entries;
	const running = { "pi.live": { run: {} } };
	const tool = {
		...answer,
		model: [
			{
				role: "assistant",
				stopReason: "toolUse",
				content: [{ type: "text", text: "Checking…" }, { type: "toolCall" }],
			},
		],
	};
	b.call.update(view([input], running));
	t.mock.timers.tick(250000);
	b.call.update(view([input, tool], running));
	t.mock.timers.tick(100000);
	assert.equal(b.track.enabled, false);
	assert.equal(b.spoken.length, 0);
	assert.deepEqual(b.failures, []);
	b.call.update(view([input, tool, { ...answer, id: 3 }]));
	assert.equal(b.spoken[0].text, "Ti sento.");
	b.call.skip();
	t.mock.timers.tick(350);
	assert.equal(b.track.enabled, true);
	b.capture()();
	await flush();
	const more = view([input, tool, { ...answer, id: 3 }, { ...input, id: 4 }], running);
	b.call.update(more);
	t.mock.timers.tick(200000);
	b.call.update(more);
	t.mock.timers.tick(100001);
	assert.deepEqual(b.failures, ["noReply"]);
	assert.equal(b.track.readyState, "ended");
});
it("never captures while local playback is unavailable and releases an abandoned retry", async (t) => {
	const b = await browser(t, { answer: () => final });
	t.mock.method(b.speechSynthesis, "getVoices", () => []);
	b.capture()();
	await flush();
	b.call.update(exchange());
	for (let i = 0; i < 20; i++) t.mock.timers.tick(100);
	assert.equal(b.phases.at(-1), "playback");
	assert.equal(b.track.enabled, false);
	assert.equal(b.spoken.length, 0);
	t.mock.timers.tick(90001);
	assert.deepEqual(b.failures, ["quiet"]);
	assert.equal(b.track.readyState, "ended");
});
it("an actual device mute stops capture; it cannot rearm after playback", async (t) => {
	const b = await browser(t, { answer: () => final });
	b.capture()();
	await flush();
	b.call.update(exchange());
	b.track.muted = true;
	b.track.onmute!();
	b.call.skip();
	t.mock.timers.tick(350);
	assert.deepEqual(b.failures, ["callCapture"]);
	assert.equal(b.track.readyState, "ended");
});

it("native mute discards a racing final; replay and resume wait for confirmed device stop", async (t) => {
	const commands: string[] = [];
	const blocked = () => Promise.withResolvers<Input>();
	let reading = blocked();
	const b = await browser(t, {
		mac: async ({ action }) => {
			commands.push(action);
			if (action === "start") return { state: "started" };
			if (action === "pause") return { state: "paused" };
			return reading.promise;
		},
	});
	async function deliver() {
		const old = reading;
		reading = blocked();
		old.resolve({ state: "frame", result: final, level: 0.1, seconds: 0.5 });
		await flush();
	}
	b.call.mute();
	await deliver();
	assert.equal(b.phases.at(-1), "muted");
	assert.equal(b.submits.length, 0);
	b.call.resume();
	await flush();
	await deliver();
	assert.equal(b.submits.length, 1);
	assert.equal(b.phases.at(-1), "waiting");
	b.call.update(exchange());
	assert.equal(b.phases.at(-1), "speaking");
	b.spoken[0].onend!(new Event("end") as SpeechSynthesisEvent);
	t.mock.timers.tick(0);
	t.mock.timers.tick(350);
	await flush();
	assert.equal(b.phases.at(-1), "listening");
	b.call.replay();
	assert.equal(b.spoken.length, 1);
	await deliver();
	assert.equal(b.spoken.length, 2);
	assert.deepEqual(commands, ["start", "read", "pause", "start", "read", "start", "read", "pause"]);
	b.call.close();
	await flush();
	assert.equal(b.submits.length, 1);
	assert.deepEqual(b.failures, []);
});
