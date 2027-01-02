// A separate, explicitly installed macOS companion. Only a paired owner
// sign-in may start capture. The OS separately controls audio permission.
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Input, Recognition } from "./calls.ts";
import { program } from "./native.ts";

export const MICROPHONE = "prxjai.voice.microphone";
const clipLimit = 28 * 32000;
const empty = Buffer.alloc(0);

// The page never supplies a person, sign-in or origin. No new browser
// credentials. One binding per installation, removed explicitly to pair again.
export function device(home: string, identity: { dataDir: string; person: string; signIn?: string; origin: string }) {
	const paths = program(home, MICROPHONE);
	if (!paths) return;
	if (!identity.signIn) throw new Error("signed-in page required");
	const { service, exe, check } = paths;
	const path = join(service, "paired");
	const digest = createHash("sha256")
		.update(JSON.stringify([identity.dataDir, identity.person, identity.signIn, identity.origin]))
		.digest("hex");
	function paired() {
		if (!lstatSync(path, { throwIfNoEntry: false })) return false;
		const stat = check(path);
		if (stat.size !== 64 || stat.nlink !== 1 || stat.mode & 0o077 || readFileSync(path, "utf8") !== digest)
			throw new Error("different client");
		return true;
	}
	const code = paired() ? "" : String(randomInt(100000, 1000000));
	return {
		code,
		exe,
		approve() {
			if (code) writeFileSync(path, digest, { flag: "wx", mode: 0o600 });
			if (!paired()) throw new Error("not paired");
		},
		paired,
	};
}

// One bounded binary pipe per call. M acknowledges that the audio engine
// stopped; the next S creates a fresh converter with no old samples.
function open(exe: string, signal: AbortSignal, failed: () => void) {
	const child = spawn(exe, [], { env: {}, cwd: "/", stdio: ["pipe", "pipe", "ignore"] });
	let closed = false;
	let response: { expected: string; done: (ok: boolean) => void } | undefined;
	let partial = empty;
	let audio = empty;
	let reading: ((block: Buffer | null) => void) | undefined;
	let active = false;
	let timeout: ReturnType<typeof setTimeout>;
	const keep = setInterval(() => {
		if (!child.stdin.write("K")) fail();
	}, 400);
	function close() {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", close);
		clearTimeout(timeout);
		clearInterval(keep);
		partial = audio = empty;
		response?.done(false);
		reading?.(null);
		child.stdin.destroy();
		child.kill("SIGKILL");
	}
	function fail() {
		if (closed) return;
		close();
		failed();
	}
	signal.addEventListener("abort", close, { once: true });
	child.once("error", fail);
	child.once("close", fail);
	child.stdin.once("error", fail);
	child.stdout.once("error", fail);
	child.stdout.once("end", fail);
	child.stdout.on("data", (data: Buffer) => {
		if (closed) return;
		partial = Buffer.concat([partial, data]);
		while (partial.length) {
			const tag = String.fromCharCode(partial[0]);
			if (tag === "A") {
				if (!active) return fail();
				if (partial.length < 5) return;
				const n = partial.readUInt32LE(1);
				if (!n || n % 2 || n > 8192) return fail();
				if (partial.length < n + 5) return;
				if (audio.length + n > 32768) return fail();
				audio = Buffer.concat([audio, partial.subarray(5, 5 + n)]);
				partial = partial.subarray(n + 5);
				if (reading && audio.length >= 640) {
					const done = reading;
					reading = undefined;
					done(audio);
					audio = empty;
				}
			} else {
				if (!response || tag !== response.expected) return fail();
				clearTimeout(timeout);
				if (tag === "R") active = true;
				if (tag === "M") active = false;
				response.done(true);
				response = undefined;
				partial = partial.subarray(1);
			}
		}
	});
	return {
		close,
		async command(value: string, expected: string) {
			if (closed || response || reading) return false;
			const reply = Promise.withResolvers<boolean>();
			response = { expected, done: reply.resolve };
			timeout = setTimeout(fail, expected === "Y" ? 45000 : 3500);
			child.stdin.write(value);
			return reply.promise;
		},
		take() {
			const out = audio;
			audio = empty;
			return out;
		},
		async read() {
			if (closed || !active || response || reading) return null;
			if (audio.length >= 640) return this.take();
			const reply = Promise.withResolvers<Buffer | null>();
			reading = reply.resolve;
			return reply.promise;
		},
	};
}

type Device = NonNullable<ReturnType<typeof device>>;
type Decoder = { feed(pcm: Uint8Array): Promise<Recognition | null> };
export function capture(device: Device, decoder: Decoder, signal: AbortSignal, failed: () => void) {
	let pipe: ReturnType<typeof open> | undefined;
	let authorized = false;
	let running = false;
	let busy = false;
	let samples = 0;
	let clip: Buffer | undefined;
	let expired: ReturnType<typeof setTimeout>;
	function deadline(ms: number) {
		clearTimeout(expired);
		expired = setTimeout(failed, ms);
	}
	signal.addEventListener(
		"abort",
		() => {
			clearTimeout(expired);
			clip = undefined;
		},
		{ once: true },
	);
	async function authorize(record: boolean) {
		if (pipe || signal.aborted) return false;
		pipe = open(device.exe, signal, failed);
		if (device.code && !(await pipe.command(`P${device.code}`, "Y"))) return false;
		if (signal.aborted || (!device.code && !device.paired())) return false;
		if (!(await pipe.command("T", "Y")) || signal.aborted) return false;
		if (record) clip = Buffer.alloc(clipLimit);
		authorized = true;
		// The page must still hold the call and ask to start after the dialogs.
		deadline(4000);
		return true;
	}
	function append(block: Buffer) {
		if (clip) {
			block = block.subarray(0, clip.length - samples * 2);
			clip.set(block, samples * 2);
		}
		samples += block.length / 2;
	}
	async function pause() {
		if (!pipe || !running || !(await pipe.command("M", "M"))) throw new Error("stop");
		running = false;
		const tail = pipe.take();
		if (clip) append(tail);
	}
	function finish(): Input {
		if (!clip) throw new Error("no recording");
		const pcm = new Uint8Array(clip.subarray(0, samples * 2));
		clip = undefined;
		authorized = false;
		pipe?.close();
		return { state: "clip", pcm };
	}
	let first = true;
	async function action(op: "start" | "read" | "pause" | "finish"): Promise<Input | null> {
		if (busy || !authorized || signal.aborted || !pipe) return null;
		busy = true;
		clearTimeout(expired);
		try {
			if (first) {
				if (op !== "start") return null;
				device.approve();
				first = false;
			} else if (!device.paired()) return null;
			if (op === "start") {
				if (running || !(await pipe.command("S", "R"))) return null;
				samples = 0;
				running = true;
				return { state: "started" };
			}
			// A final result may cross a user's mute or replay request.
			if (!running && op === "pause") return { state: "paused" };
			if (!running) return null;
			if (op === "pause" || op === "finish") {
				await pause();
				if (op === "finish") return finish();
				if (clip || (await decoder.feed(empty))?.state !== "reset") return null;
				return { state: "paused" };
			}
			// Cover the entire read, including decoder latency. Even a blocked
			// recognizer must not leave the helper listening on its own.
			deadline(3000);
			const block = await pipe.read();
			if (!block || signal.aborted) return null;
			append(block);
			if (clip && samples * 2 >= clipLimit) {
				await pause();
				return finish();
			}
			// Live PCM stays entirely on the Mac. Only an explicitly recorded
			// note returns PCM to the initiating page, after the mic is off.
			const result: Recognition | null = clip ? { state: "quiet" } : await decoder.feed(block);
			if (!result || signal.aborted) return null;
			if (result.state === "final" || result.state === "long") await pause();
			else if (samples >= 90 * 16000) {
				await pause();
				return { state: "quietLimit" };
			}
			let energy = 0;
			for (let i = 0; i < block.length; i += 2) energy += block.readInt16LE(i) ** 2;
			return {
				state: "frame",
				result,
				level: Math.sqrt(energy / (block.length / 2)) / 32768,
				seconds: samples / 16000,
			};
		} finally {
			busy = false;
			clearTimeout(expired);
			// Never rely on the slower conversation heartbeat to release input.
			if (running && !signal.aborted) deadline(1200);
		}
	}
	return { authorize, action };
}
