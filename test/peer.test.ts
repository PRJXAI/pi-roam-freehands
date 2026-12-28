// Exercise the real transport with only in-memory media, signaling and clocks.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { connectPeer } from "../freehands/peer.ts";

class Track {
	kind = "audio";
	readyState = "live";
	enabled = true;
	onended?: () => void;
	onmute?: () => void;
	stop() {
		this.readyState = "ended";
	}
}
class Stream {
	tracks: Track[];
	constructor(tracks: Track[]) {
		this.tracks = tracks;
	}
	getTracks() {
		return this.tracks;
	}
	getAudioTracks() {
		return this.tracks.filter((track) => track.kind === "audio");
	}
}

function refuse(): never {
	throw new Error();
}

function browser(t: TestContext) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const mic = new Track();
	const speaker = new Track();
	const getUserMedia = t.mock.fn(async (_constraints: MediaStreamConstraints) => new Stream([mic]));
	const audio = { srcObject: null as Stream | null, play: t.mock.fn(async () => {}), pause: t.mock.fn() };
	const sent: string[] = [];
	const channel = {
		readyState: "connecting",
		onopen() {},
		onclose() {},
		onmessage(_event: { data: string }) {},
		send: (data: string) => sent.push(data),
	};
	const replaceTrack = t.mock.fn(async (_track: Track | null) => {});
	const order: string[] = [];
	class Connection {
		connectionState = "new";
		iceGatheringState = "complete";
		localDescription = { sdp: "gathered" };
		onicegatheringstatechange() {}
		onconnectionstatechange() {}
		ontrack(_event: { track: Track }) {}
		addTrack(track: Track) {
			order.push(track.enabled ? "enabled" : "disabled");
			return { replaceTrack };
		}
		createDataChannel(label: string) {
			order.push(label);
			return channel;
		}
		async createOffer() {
			order.push("offer");
			return { type: "offer", sdp: "initial" };
		}
		async setLocalDescription() {}
		setRemoteDescription = t.mock.fn(async (_answer: RTCSessionDescriptionInit) => {});
		close = t.mock.fn();
	}
	const pc = new Connection();
	Object.assign(globalThis, {
		document: { hidden: false, createElement: () => audio },
		MediaStream: Stream,
		RTCPeerConnection: function ConnectionMock() {
			return pc;
		},
	});
	Object.assign(navigator, { mediaDevices: { getUserMedia } });
	t.after(() => {
		Reflect.deleteProperty(navigator, "mediaDevices");
		for (const key of ["document", "MediaStream", "RTCPeerConnection"]) Reflect.deleteProperty(globalThis, key);
	});
	const failures: string[] = [];
	const events: unknown[] = [];
	const options = {
		negotiate: t.mock.fn(async (_offer: string, _signal: AbortSignal) => "answer"),
		ready: t.mock.fn(() => {}),
		event: (data: unknown) => events.push(data),
		failed: (reason: string) => failures.push(reason),
	};
	type Protocol = Parameters<typeof connectPeer>[0]["protocol"];
	function start(protocol: Protocol = "codex") {
		const peer = connectPeer({ protocol, ...options });
		t.after(peer.close);
		return peer;
	}
	async function connected(protocol?: Protocol) {
		const peer = start(protocol);
		await flush();
		pc.ontrack({ track: speaker });
		channel.readyState = "open";
		channel.onopen();
		pc.connectionState = "connected";
		pc.onconnectionstatechange();
		return peer;
	}
	return {
		start,
		connected,
		pc,
		mic,
		speaker,
		channel,
		audio,
		order,
		sent,
		getUserMedia,
		replaceTrack,
		options,
		failures,
		events,
	};
}

it("negotiates gathered audio SDP, waits for all three readiness signals and sends only on request", async (t) => {
	const b = browser(t);
	b.pc.iceGatheringState = "gathering";
	const peer = b.start();
	await flush();
	assert.deepEqual(b.getUserMedia.mock.calls[0].arguments, [{ audio: { echoCancellation: true }, video: false }]);
	assert.deepEqual(b.order, ["disabled", "oai-events", "offer"]);
	assert.equal(b.options.negotiate.mock.callCount(), 0);
	b.pc.iceGatheringState = "complete";
	b.pc.onicegatheringstatechange();
	await flush();
	assert.equal(b.options.negotiate.mock.calls[0].arguments[0], "gathered");
	assert.deepEqual(b.pc.setRemoteDescription.mock.calls[0].arguments, [{ type: "answer", sdp: "answer" }]);
	b.pc.connectionState = "connected";
	b.pc.onconnectionstatechange();
	b.channel.readyState = "open";
	b.channel.onopen();
	assert.equal(b.options.ready.mock.callCount(), 0);
	assert.equal(b.mic.enabled, false);
	b.pc.ontrack({ track: b.speaker });
	b.channel.onopen();
	assert.equal(b.options.ready.mock.callCount(), 1);
	assert.equal(b.mic.enabled, true);
	assert.deepEqual(b.audio.srcObject?.tracks, [b.speaker]);
	assert.equal(b.audio.play.mock.callCount(), 1);
	b.channel.onmessage({ data: '{"type":"example","nested":{"n":1}}' });
	assert.deepEqual(b.events, [{ type: "example", nested: { n: 1 } }]);
	assert.deepEqual(b.sent, []);
	assert.ok(peer.send({ type: "command" }));
	peer.close();
	assert.deepEqual(b.sent, ['{"type":"command"}']);
	assert.equal(b.pc.close.mock.callCount(), 1);
	assert.deepEqual(b.failures, []);
});

it("cancelling negotiation aborts the request and ignores a late answer", async (t) => {
	const b = browser(t);
	const answer = Promise.withResolvers<string>();
	b.options.negotiate.mock.mockImplementation(() => answer.promise);
	const peer = b.start();
	await flush();
	const signal = b.options.negotiate.mock.calls[0].arguments[1];
	assert.equal(b.mic.enabled, false);
	peer.close();
	assert.ok(signal.aborted);
	assert.equal(b.mic.readyState, "ended");
	answer.resolve("late");
	await flush();
	assert.equal(b.pc.setRemoteDescription.mock.callCount(), 0);
	assert.deepEqual(b.failures, []);
});

it("releases a microphone approved after timeout without starting WebRTC", async (t) => {
	const b = browser(t);
	const permission = Promise.withResolvers<Stream>();
	b.getUserMedia.mock.mockImplementation(() => permission.promise);
	b.start();
	t.mock.timers.tick(30_000);
	permission.resolve(new Stream([b.mic]));
	await flush();
	assert.equal(b.mic.readyState, "ended");
	assert.deepEqual(b.order, []);
	assert.deepEqual(b.failures, ["capture"]);
});

it("mute releases input but keeps playback, and a second mute cancels a double Resume", async (t) => {
	const b = browser(t);
	const peer = await b.connected("realtime");
	peer.mute();
	assert.equal(b.mic.readyState, "ended");
	assert.deepEqual(b.replaceTrack.mock.calls[0].arguments, [null]);
	assert.equal(b.speaker.readyState, "live");
	assert.equal(b.audio.pause.mock.callCount(), 0);
	const permission = Promise.withResolvers<Stream>();
	b.getUserMedia.mock.mockImplementationOnce(() => permission.promise);
	const first = peer.resume();
	assert.equal(peer.resume(), first);
	peer.mute();
	const fresh = new Track();
	b.getUserMedia.mock.mockImplementationOnce(async () => new Stream([fresh]));
	await peer.resume();
	const stale = new Track();
	permission.resolve(new Stream([stale]));
	await first;
	assert.equal(stale.readyState, "ended");
	assert.equal(b.replaceTrack.mock.callCount(), 2);
	assert.equal(b.replaceTrack.mock.calls[1].arguments[0], fresh);
	assert.equal(fresh.enabled, true);
	peer.close();
	assert.equal(fresh.readyState, "ended");
	assert.deepEqual(b.sent, []);
	assert.deepEqual(b.failures, []);
});

it("End stops a replacement immediately, even before replaceTrack resolves", async (t) => {
	const b = browser(t);
	const peer = await b.connected();
	peer.mute();
	const replacement = new Track();
	const pending = Promise.withResolvers<void>();
	b.getUserMedia.mock.mockImplementation(async () => new Stream([replacement]));
	b.replaceTrack.mock.mockImplementation(() => pending.promise);
	const done = peer.resume();
	await flush();
	assert.equal(replacement.enabled, false);
	peer.close();
	assert.equal(replacement.readyState, "ended");
	pending.resolve();
	await done;
	assert.equal(replacement.enabled, false);
	assert.deepEqual(b.failures, []);
});

for (const final of [true, false]) {
	it(`Live stops both tracks at End, then closes on ${final ? "session.closed" : "timeout"}`, async (t) => {
		const b = browser(t);
		const peer = await b.connected("live");
		assert.equal(b.mic.enabled, false);
		b.channel.onmessage({ data: '{"type":"session.started"}' });
		assert.equal(b.mic.enabled, true);
		b.events.length = 0;
		peer.close();
		peer.close();
		assert.equal(b.mic.readyState, "ended");
		assert.equal(b.speaker.readyState, "ended");
		assert.equal(b.audio.srcObject, null);
		assert.equal(b.audio.pause.mock.callCount(), 1);
		assert.equal(peer.send({ type: "late" }), false);
		assert.deepEqual(b.sent, ['{"type":"session.close"}']);
		b.channel.onmessage({ data: '{"type":"other"}' });
		assert.equal(b.pc.close.mock.callCount(), 0);
		if (final) b.channel.onmessage({ data: '{"type":"session.closed"}' });
		else t.mock.timers.tick(15_000);
		assert.equal(b.pc.close.mock.callCount(), 1);
		assert.deepEqual(b.events, []);
		assert.deepEqual(b.failures, []);
	});
}

it("playback refusal closes the mic instead of leaving a one-way call", async (t) => {
	const b = browser(t);
	b.audio.play.mock.mockImplementation(async () => refuse());
	await b.connected();
	assert.deepEqual(b.failures, ["playback"]);
	assert.equal(b.mic.readyState, "ended");
});

it("a missing WebRTC API never requests microphone access", async (t) => {
	const b = browser(t);
	Reflect.deleteProperty(globalThis, "RTCPeerConnection");
	b.start();
	await flush();
	assert.equal(b.getUserMedia.mock.callCount(), 0);
	assert.deepEqual(b.failures, ["unsupported"]);
});

it("a stalled ICE gather times out without calling the provider", async (t) => {
	const b = browser(t);
	b.pc.iceGatheringState = "gathering";
	b.start();
	await flush();
	t.mock.timers.tick(30_000);
	b.pc.iceGatheringState = "complete";
	b.pc.onicegatheringstatechange();
	await flush();
	assert.equal(b.options.negotiate.mock.callCount(), 0);
	assert.equal(b.mic.readyState, "ended");
	assert.deepEqual(b.failures, ["network"]);
});

it("a failing ready callback never opens the microphone", async (t) => {
	const b = browser(t);
	b.options.ready.mock.mockImplementation(refuse);
	await b.connected();
	assert.equal(b.mic.enabled, false);
	assert.equal(b.mic.readyState, "ended");
	assert.deepEqual(b.failures, ["network"]);
});

it("a refused authorization never enables the microphone", async (t) => {
	const b = browser(t);
	b.options.negotiate.mock.mockImplementation(async () => refuse());
	b.start();
	await flush();
	assert.equal(b.mic.enabled, false);
	assert.equal(b.mic.readyState, "ended");
	assert.equal(b.pc.setRemoteDescription.mock.callCount(), 0);
	assert.deepEqual(b.failures, ["network"]);
});

it("an interrupted input ends playback and reports capture failure once", async (t) => {
	const b = browser(t);
	await b.connected();
	b.mic.onmute?.();
	b.mic.onended?.();
	assert.equal(b.speaker.readyState, "ended");
	assert.deepEqual(b.failures, ["capture"]);
});

it("a denied Resume ends the call and reports only the capture failure", async (t) => {
	const b = browser(t);
	const peer = await b.connected();
	peer.mute();
	b.getUserMedia.mock.mockImplementation(async () => refuse());
	await peer.resume();
	b.channel.onclose();
	assert.deepEqual(b.failures, ["capture"]);
	assert.equal(b.speaker.readyState, "ended");
});

it("disconnect ends capture and drops subsequent events", async (t) => {
	const b = browser(t);
	await b.connected();
	b.pc.connectionState = "disconnected";
	b.pc.onconnectionstatechange();
	b.channel.onmessage({ data: '{"type":"late"}' });
	assert.deepEqual(b.events, []);
	assert.deepEqual(b.failures, ["network"]);
	assert.equal(b.mic.readyState, "ended");
});
