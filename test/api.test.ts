// Exercise the real private-file checks and HTTP envelopes with a temporary
// home and intercepted fetch. No user configuration, network or audio devices.
import assert from "node:assert/strict";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { negotiate, readProfiles } from "../freehands/api.ts";

const live = { id: "openai-live", protocol: "live", baseUrl: "https://voice.example/v1", apiKey: "fixture-only" };
const realtime = {
	id: "desk",
	protocol: "realtime",
	model: "local/voice:2",
	baseUrl: "http://127.0.0.1:8080/speech/v1/",
};
const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const answer = "v=0\r\nm=audio 9000 UDP/TLS/RTP/SAVPF 111\r\n";
const signal = new AbortController().signal;

function home(t: TestContext) {
	const root = mkdtempSync(join(import.meta.dirname, ".providers-"));
	const previous = process.env.HOME;
	process.env.HOME = root;
	t.after(() => {
		if (previous === undefined) delete process.env.HOME;
		else process.env.HOME = previous;
		rmSync(root, { recursive: true, force: true });
	});
	assert.equal(homedir(), root);
	const dir = join(root, ".config", "pi-roam-freehands");
	const path = join(dir, "providers.json");
	function write(...profiles: unknown[]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(path, JSON.stringify({ profiles }), { mode: 0o600 });
	}
	return { root, dir, path, write };
}

function provider(t: TestContext, respond: (request: Request) => Response | Promise<Response>) {
	const requests: Request[] = [];
	t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
		const request = new Request(input, init);
		requests.push(request);
		return respond(request);
	});
	home(t).write(live, realtime);
	const profiles = readProfiles();
	return { profiles, requests };
}

it("absent config writes nothing; a read returns only the chosen public fields in file order", (t) => {
	const { root, dir, write } = home(t);
	assert.deepEqual(readProfiles(), []);
	assert.deepEqual(readdirSync(root), []);
	write(live, realtime);
	const profiles = readProfiles();
	assert.deepEqual(profiles, [
		{ id: live.id, protocol: live.protocol, baseUrl: live.baseUrl, model: "gpt-live-1.2" },
		{ ...realtime, baseUrl: "http://127.0.0.1:8080/speech/v1" },
	]);
	assert.ok(profiles.every(Object.isFrozen));
	assert.deepEqual(readdirSync(dir), ["providers.json"]);
	write({ ...live, model: "gpt-live-custom" });
	assert.equal(readProfiles()[0].model, "gpt-live-custom");
});

it("rejects wrong mode, owner, nonfiles and symlinks in or above the private file", (t) => {
	const { dir, path, write } = home(t);
	write(live);
	const owner = t.mock.method(process as { geteuid(): number }, "geteuid", () => -1);
	assert.throws(readProfiles, { message: "config" });
	owner.mock.restore();
	for (const mode of [0o400, 0o644]) {
		chmodSync(path, mode);
		assert.throws(readProfiles, { message: "config" });
	}
	chmodSync(path, 0o600);
	renameSync(path, `${path}.copy`);
	mkdirSync(path);
	assert.throws(readProfiles, { message: "config" });
	rmSync(path, { recursive: true });
	symlinkSync(`${path}.copy`, path);
	assert.throws(readProfiles, { message: "config" });
	rmSync(path);
	renameSync(`${path}.copy`, path);
	assert.equal(readProfiles().length, 1);
	renameSync(dir, `${dir}.copy`);
	symlinkSync(`${dir}.copy`, dir);
	assert.throws(readProfiles, { message: "config" });
});

it("rejects an entire malformed file without returning partial results or parsing details", (t) => {
	const { path, write } = home(t);
	write(live, live);
	assert.throws(readProfiles, { message: "config" });
	for (const text of [
		'{"profiles": [fixture-only',
		'{"profiles":[],"extra":true}',
		"[]",
		`${" ".repeat(65536)}{"profiles":[]}`,
	]) {
		writeFileSync(path, text);
		assert.throws(readProfiles, { message: "config" });
	}
	for (const patch of [
		{ id: "codex" },
		{ id: "Bad" },
		{ id: "two--dashes" },
		{ protocol: "custom" },
		{ protocol: "realtime" },
		{ model: "" },
		{ model: null },
		{ model: "bad model" },
		{ apiKey: "" },
		{ apiKey: "$KEY" },
		{ apiKey: "!cmd" },
		{ apiKey: "value\r\nextra" },
		{ apiKey: undefined },
		{ command: "disabled" },
		{ tools: [] },
		{ voice: "marin" },
		{ transcriptionModel: "other" },
		{ protocol: "realtime", model: "voice", voice: 123 },
	]) {
		write(realtime, { ...live, ...patch });
		assert.throws(readProfiles, { message: "config" });
	}
});

it("allows explicit loopback but not remote HTTP, ambiguous origins or URL credentials", (t) => {
	const { write } = home(t);
	for (const baseUrl of ["http://localhost:9000/v1", "http://[::1]/v1", "https://127.0.0.1/v1"]) {
		write({ ...realtime, baseUrl });
		assert.equal(readProfiles()[0].baseUrl, baseUrl);
	}
	for (const baseUrl of [
		"/v1",
		"ftp://example.org",
		"http://example.org/v1",
		"http://localhost.example/v1",
		"http://127.1/v1",
		"https://name@voice.example/v1",
		"https://@voice.example/v1",
		"https://voice.example/?",
		"https://voice.example/#",
		"https://voice.example/v1/../v2",
		"https://voice.example/v1?arg=value",
		"https://voice.example/v1#x",
		"https://bad host/v1",
	]) {
		write({ ...live, baseUrl });
		assert.throws(readProfiles, { message: "config" });
	}
});

it("Live sends JSON with client delegation, no recording and only the fixed offer, returning only SDP", async (t) => {
	const { profiles, requests } = provider(t, () =>
		Response.json(
			{
				session: { id: "not-for-the-page" },
				transport: { type: "webrtc", sdp: answer },
			},
			{ status: 201 },
		),
	);
	assert.equal(await negotiate(profiles[0], offer, signal), answer);
	assert.equal(requests.length, 1);
	const [request] = requests;
	assert.equal(request.url, "https://voice.example/v1/live/sessions");
	assert.equal(request.method, "POST");
	assert.equal(request.redirect, "error");
	assert.equal(request.credentials, "omit");
	assert.equal(request.headers.get("authorization"), `Bearer ${live.apiKey}`);
	assert.equal(request.headers.get("content-type"), "application/json");
	const body = await request.json();
	assert.match(body.session.instructions, /language the caller is speaking now/);
	assert.deepEqual(body, {
		session: {
			model: "gpt-live-1.2",
			instructions: body.session.instructions,
			delegation: { type: "client" },
			store: false,
		},
		transport: { type: "webrtc", sdp: offer },
	});
});

it("Realtime sends multipart SDP and the selected model, transcription, interruption and no tools or inherited key", async (t) => {
	const { profiles, requests } = provider(t, () => new Response(answer));
	assert.equal(await negotiate(profiles[1], offer, signal), answer);
	assert.equal(requests.length, 1);
	const [request] = requests;
	assert.equal(request.url, "http://127.0.0.1:8080/speech/v1/realtime/calls");
	assert.equal(request.method, "POST");
	assert.equal(request.redirect, "error");
	assert.equal(request.headers.has("authorization"), false);
	assert.match(request.headers.get("content-type") ?? "", /^multipart\/form-data; boundary=/);
	const form = await request.formData();
	assert.deepEqual([...form.keys()], ["sdp", "session"]);
	assert.equal(form.get("sdp"), offer);
	const session = JSON.parse(String(form.get("session")));
	assert.match(session.instructions, /switching when they switch/);
	assert.deepEqual(session, {
		type: "realtime",
		model: realtime.model,
		instructions: session.instructions,
		tools: [],
		tool_choice: "none",
		audio: {
			input: {
				transcription: { model: "gpt-transcribe" },
				turn_detection: {
					type: "server_vad",
					create_response: true,
					interrupt_response: true,
					silence_duration_ms: 600,
				},
			},
			output: { voice: "marin" },
		},
	});
});

it("can use a compatible provider's own caption model and voice", async (t) => {
	const { requests } = provider(t, () => new Response(answer));
	const { write } = home(t);
	write({ ...realtime, voice: "local-voice", transcriptionModel: "local/caption" });
	await negotiate(readProfiles()[0], offer, signal);
	const session = JSON.parse(String((await requests[0].formData()).get("session")));
	assert.deepEqual(session.audio.input.transcription, { model: "local/caption" });
	assert.equal(session.audio.output.voice, "local-voice");
});
it("does not contact a provider for copied profiles, invalid offers or pre-cancelled work", async (t) => {
	const {
		profiles: [profile],
		requests,
	} = provider(t, () => new Response(answer));
	await assert.rejects(negotiate({ ...profile }, offer, signal), { message: "config" });
	for (const bad of ["", "not SDP", `${offer}m=video 9\r\n`, offer + "x".repeat(65536)]) {
		await assert.rejects(negotiate(profile, bad, signal), { message: "offer" });
	}
	await assert.rejects(negotiate(profile, offer, AbortSignal.abort("private")), { message: "aborted" });
	assert.equal(requests.length, 0);
});

it("never follows redirects, retries, falls back or passes through provider failures", async (t) => {
	let status = 0;
	const { profiles, requests } = provider(t, () => {
		if (!status) throw new Error("private network details");
		return new Response("private diagnostics", { status, headers: { Location: "https://other.example/" } });
	});
	const failures = [
		[0, "provider"],
		[307, "provider"],
		[401, "auth"],
		[403, "auth"],
		[429, "rate"],
		[500, "provider"],
	] as const;
	for (const [code, message] of failures) {
		status = code;
		await assert.rejects(negotiate(profiles[0], offer, signal), { message });
	}
	assert.deepEqual(
		requests.map((request) => request.url),
		failures.map(() => "https://voice.example/v1/live/sessions"),
	);
});

it("rejects invalid answers, echoed authorization and excessive decoded streams before EOF", async (t) => {
	let response: Response;
	const { profiles } = provider(t, () => response);
	const cancelled = t.mock.fn();
	for (response of [
		new Response("private details"),
		Response.json({ transport: { type: "webrtc", sdp: `${answer}provider diagnostics` } }),
		Response.json({ transport: { type: "webrtc", sdp: answer } }, { headers: { "content-length": "200000" } }),
		Response.json({ transport: { type: "webrtc", sdp: "not SDP" } }),
		Response.json({ transport: { type: "other", sdp: answer } }),
		Response.json({ transport: { type: "webrtc", sdp: `${answer}a=${live.apiKey}\r\n` } }),
		new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array(128 * 1024));
					controller.enqueue(new Uint8Array(1));
				},
				cancel: cancelled,
			}),
		),
	])
		await assert.rejects(negotiate(profiles[0], offer, signal), { message: "answer" });
	assert.equal(cancelled.mock.callCount(), 1);
	response = Response.json({ transport: { type: "webrtc", sdp: answer } });
	await assert.rejects(negotiate(profiles[1], offer, signal), { message: "answer" });
});

it("cancels a stalled response even after headers arrived", async (t) => {
	const caller = new AbortController();
	const cancelled = t.mock.fn();
	const { profiles } = provider(
		t,
		() =>
			new Response(
				new ReadableStream(
					{
						pull() {
							caller.abort("private reason");
						},
						cancel: cancelled,
					},
					{ highWaterMark: 0 },
				),
			),
	);
	await assert.rejects(negotiate(profiles[1], offer, caller.signal), { message: "aborted" });
	assert.equal(cancelled.mock.callCount(), 1);
});

it("bounds negotiation and distinguishes a caller cancellation from the server deadline", async (t) => {
	const deadline = new AbortController();
	const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
	const { profiles } = provider(
		t,
		(request) =>
			new Promise((_resolve, reject) => {
				request.signal.addEventListener("abort", () => reject(new Error("private cause")), { once: true });
			}),
	);
	const caller = new AbortController();
	const first = negotiate(profiles[0], offer, caller.signal);
	caller.abort("private reason");
	await assert.rejects(first, { message: "aborted" });
	const second = negotiate(profiles[1], offer, signal);
	deadline.abort();
	await assert.rejects(second, { message: "timeout" });
	assert.deepEqual(
		timeout.mock.calls.map((call) => call.arguments),
		[[15_000], [15_000]],
	);
});
