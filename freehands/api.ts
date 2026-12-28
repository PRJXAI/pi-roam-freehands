import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { liveInstructions } from "./instructions.ts";

// Only the server reads profiles. Resolve the owner's selection afresh at Start;
// neither a copy from the page nor changing a URL on a profile can use its key.
export interface ApiProfile {
	readonly id: string;
	readonly protocol: "live" | "realtime";
	readonly model: string;
	readonly baseUrl: string;
	readonly voice?: string;
	readonly transcriptionModel?: string;
}
const credentials = new WeakMap<ApiProfile, string | undefined>();
const maxSdp = 64 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function fields(value: unknown, allowed: string[]): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => allowed.includes(key))
	);
}

function modelName(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/.test(value);
}
function parseProfile(value: unknown): ApiProfile {
	if (!fields(value, ["id", "protocol", "model", "baseUrl", "apiKey", "voice", "transcriptionModel"]))
		throw new Error("config");
	const {
		id,
		protocol,
		model = protocol === "live" ? "gpt-live-1.2" : undefined,
		baseUrl,
		apiKey,
		voice,
		transcriptionModel,
	} = value;
	if (
		typeof id !== "string" ||
		id.length > 64 ||
		!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) ||
		id === "codex" ||
		(protocol !== "live" && protocol !== "realtime") ||
		!modelName(model) ||
		(voice !== undefined && (protocol !== "realtime" || !modelName(voice))) ||
		(transcriptionModel !== undefined && (protocol !== "realtime" || !modelName(transcriptionModel))) ||
		typeof baseUrl !== "string" ||
		baseUrl.length > 2048 ||
		!/^https?:\/\/(?:[\w.-]+|\[[0-9A-Fa-f:]+\])(?::\d+)?(?:\/[\w.~-]+)*\/?$/.test(baseUrl) ||
		/\/\.{1,2}(?:\/|$)/.test(baseUrl)
	)
		throw new Error("config");

	const url = new URL(baseUrl);
	// Match the literal authority, not a short or numeric alias expanded by URL.
	const local = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(baseUrl);
	if (!local && (url.protocol !== "https:" || apiKey === undefined)) throw new Error("config");
	if (
		apiKey !== undefined &&
		(typeof apiKey !== "string" || apiKey.length > 4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(apiKey))
	)
		throw new Error("config");
	const profile: ApiProfile = Object.freeze({
		id,
		protocol,
		model,
		baseUrl: url.href.replace(/\/$/, ""),
		...(transcriptionModel ? { transcriptionModel } : {}),
		...(voice ? { voice } : {}),
	});
	credentials.set(profile, apiKey);
	return profile;
}

// No discovery, writes or shell expansion. Check each component below home and
// verify the opened file, not just its name. Never propagate JSON or OS errors.
export function readProfiles(): ApiProfile[] {
	try {
		const home = homedir();
		if (!isAbsolute(home)) throw new Error("config");
		const config = join(home, ".config");
		const dir = join(config, "pi-roam-freehands");
		for (const path of [config, dir]) {
			const parent = lstatSync(path, { throwIfNoEntry: false });
			if (!parent) return [];
			if (!parent.isDirectory() || parent.uid !== process.geteuid?.() || (parent.mode & 0o022) !== 0)
				throw new Error("config");
		}
		const path = join(dir, "providers.json");
		const file = lstatSync(path, { throwIfNoEntry: false });
		if (!file) return [];
		if (!file.isFile()) throw new Error("config");
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (
				!stat.isFile() ||
				stat.dev !== file.dev ||
				stat.ino !== file.ino ||
				stat.uid !== process.geteuid?.() ||
				(stat.mode & 0o7777) !== 0o600 ||
				stat.size > 64 * 1024
			)
				throw new Error("config");
			const bytes = Buffer.alloc(stat.size + 1);
			if (readSync(fd, bytes) !== stat.size) throw new Error("config");
			const data: unknown = JSON.parse(utf8.decode(bytes.subarray(0, stat.size)));
			if (!fields(data, ["profiles"]) || !Array.isArray(data.profiles) || data.profiles.length > 32)
				throw new Error("config");
			const profiles = data.profiles.map(parseProfile);
			if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) throw new Error("config");
			return profiles;
		} finally {
			closeSync(fd);
		}
	} catch {
		throw new Error("config");
	}
}

function requestBody(profile: ApiProfile, offer: string) {
	const { model } = profile;
	if (profile.protocol === "live") {
		return JSON.stringify({
			session: { model, instructions: liveInstructions, delegation: { type: "client" }, store: false },
			transport: { type: "webrtc", sdp: offer },
		});
	}
	const form = new FormData();
	form.set("sdp", offer);
	form.set(
		"session",
		JSON.stringify({
			type: "realtime",
			model,
			instructions: liveInstructions,
			tools: [],
			tool_choice: "none",
			audio: {
				input: {
					transcription: {
						model: profile.transcriptionModel ?? "gpt-transcribe",
					},
					turn_detection: {
						type: "server_vad",
						create_response: true,
						interrupt_response: true,
						silence_duration_ms: 600,
					},
				},
				output: { voice: profile.voice ?? "marin" },
			},
		}),
	);
	return form;
}

// Check the signaling envelope only. The peer validates SDP semantics.
export function audioSdp(value: unknown): value is string {
	if (typeof value !== "string" || value.length > maxSdp || Buffer.byteLength(value) > maxSdp) return false;
	const lines = value.trimEnd().split(/\r?\n/);
	return (
		lines[0] === "v=0" &&
		lines.some((line) => line.startsWith("m=audio ")) &&
		lines.every((line) => (line.startsWith("m=") ? /^m=(audio|application) \d/.test(line) : /^[a-z]=.+$/.test(line)))
	);
}

async function readAnswer(response: Response, live: boolean, signal: AbortSignal): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new Error("answer");
	const cancel = () => void reader.cancel().catch(() => {});
	signal.addEventListener("abort", cancel, { once: true });
	try {
		signal.throwIfAborted();
		// Bound decoded bytes even for compressed and chunked responses. Allow
		// room for Live's JSON envelope and escaped SDP line endings.
		const bytes = new Uint8Array(2 * maxSdp);
		if (Number(response.headers.get("content-length")) > bytes.length) throw new Error("answer");
		let size = 0;
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (size + value.length > bytes.length) throw new Error("answer");
			bytes.set(value, size);
			size += value.length;
		}
		const text = utf8.decode(bytes.subarray(0, size));
		if (!live) return text;
		const transport = JSON.parse(text)?.transport;
		return transport?.type === "webrtc" ? transport.sdp : undefined;
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
	}
}

export async function negotiate(profile: ApiProfile, offer: string, signal: AbortSignal): Promise<string> {
	if (!credentials.has(profile)) throw new Error("config");
	if (!audioSdp(offer)) throw new Error("offer");
	const key = credentials.get(profile);
	const live = profile.protocol === "live";
	const target = profile.baseUrl + (live ? "/live/sessions" : "/realtime/calls");
	const request = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
	let response: Response | undefined;
	try {
		request.throwIfAborted();
		const headers = new Headers({ Accept: live ? "application/json" : "application/sdp" });
		if (live) headers.set("Content-Type", "application/json");
		if (key) headers.set("Authorization", `Bearer ${key}`);
		response = await fetch(target, {
			method: "POST",
			headers,
			body: requestBody(profile, offer),
			redirect: "error",
			credentials: "omit",
			cache: "no-store",
			signal: request,
		});
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw new Error("provider");
		}
		const answer = await readAnswer(response, live, request);
		request.throwIfAborted();
		if (!audioSdp(answer) || (key && answer.includes(key))) throw new Error("answer");
		return answer;
	} catch {
		if (signal.aborted) throw new Error("aborted");
		if (request.aborted) throw new Error("timeout");
		if (response?.status === 401 || response?.status === 403) throw new Error("auth");
		if (response?.status === 429) throw new Error("rate");
		throw new Error(response?.ok ? "answer" : "provider");
	}
}
