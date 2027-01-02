import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Recognition } from "./calls.ts";

export const SPEECH = "prxjai.voice.speech";
const idleMs = 600_000;
const empty = new Uint8Array();
const modelName = "parakeet-tdt-0.6b-v3-Q8_0.gguf";

// Both helpers are opt-in local builds. Reject a partial or writable installation.
export function program(home: string, name: typeof SPEECH | "prxjai.voice.microphone") {
	const service = join(home, ".local/share/pi-roam-freehands", name);
	if (!isAbsolute(home)) throw new Error("home");
	if (!lstatSync(service, { throwIfNoEntry: false })) return;
	const exe = join(service, name);
	function check(path: string, directory = false) {
		const stat = lstatSync(path);
		if (stat.uid !== process.geteuid?.() || stat.mode & 0o022 || !(directory ? stat.isDirectory() : stat.isFile()))
			throw new Error("unsafe service");
		return stat;
	}
	for (const dir of [
		join(home, ".local"),
		join(home, ".local/share"),
		join(home, ".local/share/pi-roam-freehands"),
		service,
	])
		check(dir, true);
	const binary = check(exe);
	const checksum = `${exe}.sha256`;
	if (!(binary.mode & 0o100) || binary.size > 32 * 1024 * 1024 || check(checksum).size > 66)
		throw new Error("invalid program");
	if (createHash("sha256").update(readFileSync(exe)).digest("hex") !== readFileSync(checksum, "utf8").trim())
		throw new Error("program mismatch");
	return { service, exe, check };
}

function installed(home: string) {
	const paths = program(home, SPEECH);
	if (!paths) return;
	const { exe, service, check } = paths;
	const models = join(service, "models");
	check(models, true);
	check(join(models, "parakeet"), true);
	// The service verifies the full model digest before loading.
	check(join(models, "parakeet", modelName));
	return { exe, models };
}

function event(line: string): Recognition {
	const { state, language, text } = JSON.parse(line);
	switch (state) {
		case "quiet":
		case "hearing":
		case "reset":
		case "unclear":
		case "long":
			return { state };
		case "final":
			if (
				typeof language === "string" &&
				/^[a-z]{2,3}$/.test(language) &&
				typeof text === "string" &&
				text.length <= 4096 &&
				text.trim() &&
				!/\p{Cc}/u.test(text)
			)
				return { state, language, text: text.trim() };
	}
	throw new Error("invalid speech response");
}

// Private pipes, one response per command. A timeout, malformed response or
// interrupted command destroys the worker: no stale reply can enter another turn.
function launch(paths: NonNullable<ReturnType<typeof installed>>, failed: () => void) {
	const child = spawn(paths.exe, [paths.models], { cwd: paths.models, env: {}, stdio: ["pipe", "pipe", "ignore"] });
	const ready = Promise.withResolvers<boolean>();
	const exited = Promise.withResolvers<void>();
	let dead = false;
	let loaded = false;
	let partial = "";
	let pending: ((result: Recognition | null) => void) | undefined;
	let timer = setTimeout(stop, 45000);
	function stop() {
		if (dead) return;
		dead = true;
		clearTimeout(timer);
		ready.resolve(false);
		pending?.(null);
		child.stdin.destroy();
		child.kill();
		timer = setTimeout(() => child.kill("SIGKILL"), 1500);
		timer.unref();
		failed();
	}
	child.once("close", () => {
		stop();
		clearTimeout(timer);
		exited.resolve();
	});
	child.once("error", stop);
	child.stdin.once("error", stop);
	child.stdout.once("error", stop);
	child.stdout.once("end", stop);
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (data: string) => {
		if (dead) return;
		partial += data;
		if (partial.length > 32768) return stop();
		const end = partial.indexOf("\n");
		if (end < 0) return;
		if (end !== partial.length - 1) return stop();
		const line = partial.slice(0, -1);
		partial = "";
		clearTimeout(timer);
		try {
			if (!loaded) {
				const hello = JSON.parse(line);
				if (hello.service !== SPEECH || hello.version !== 1 || hello.state !== "ready") return stop();
				loaded = true;
				return ready.resolve(true);
			}
			if (!pending) return stop();
			const result = event(line);
			pending(result);
			pending = undefined;
		} catch {
			stop();
		}
	});
	async function request(op: "R" | "F" | "C", pcm: Uint8Array = empty) {
		if (dead || !loaded || pending) return null;
		const reply = Promise.withResolvers<Recognition | null>();
		pending = reply.resolve;
		const packet = Buffer.allocUnsafe(5 + pcm.length);
		packet[0] = op.charCodeAt(0);
		packet.writeUInt32LE(pcm.length, 1);
		packet.set(pcm, 5);
		timer = setTimeout(stop, op === "R" ? 3000 : 15000);
		child.stdin.write(packet);
		const result = await reply.promise;
		if (
			!result ||
			(op === "R") !== (result.state === "reset") ||
			(op === "C" && result.state !== "final" && result.state !== "unclear")
		) {
			stop();
			return null;
		}
		return result;
	}
	return { ready: ready.promise, exited: exited.promise, request, stop, busy: () => !loaded || !!pending };
}

// One owner, one microphone lease and one warm model across conversations.
// Each lease is pinned to its Calls object + page by server.ts. On a clean
// release, wipe VAD history immediately and keep only the weights for 10 min.
export function speechService(home = homedir(), idle = idleMs) {
	let worker: ReturnType<typeof launch> | undefined;
	let lost: (() => void) | undefined;
	let timer: ReturnType<typeof setTimeout>;
	let clearing: Promise<Recognition | null> | undefined;
	let closed = false;
	const retiring = new Set<Promise<void>>();
	function acquire(signal: AbortSignal, onFailure: () => void) {
		if (closed || signal.aborted) return "unavailable" as const;
		// Allow an immediate retry while a cancelled process is reaped, but
		// never build up an unbounded line of children on repeated aborts.
		if (lost || retiring.size > 1) return "busy" as const;
		if (!worker) {
			const paths = installed(home);
			if (!paths) return;
			const created = launch(paths, () => {
				if (worker !== created) return;
				worker = undefined;
				retiring.add(created.exited);
				void created.exited.then(() => retiring.delete(created.exited));
				clearTimeout(timer);
				clearing = undefined;
				const notify = lost;
				lost = undefined;
				notify?.();
			});
			worker = created;
		}
		clearTimeout(timer);
		const proc = worker;
		const owner = () => onFailure();
		lost = owner;
		const active = () => !signal.aborted && lost === owner && worker === proc;
		const ready = (clearing ?? proc.ready).then((ok) => !!ok && active());
		signal.addEventListener(
			"abort",
			() => {
				if (lost !== owner) return;
				lost = undefined;
				if (proc.busy()) return proc.stop();
				clearing = proc.request("R");
				timer = setTimeout(proc.stop, idle);
				timer.unref();
			},
			{ once: true },
		);
		return {
			ready,
			async feed(pcm: Uint8Array) {
				if (!active() || pcm.length > 32768 || pcm.length % 2) return null;
				const result = await proc.request(pcm.length ? "F" : "R", pcm);
				return active() ? result : null;
			},
			async decode(pcm: Uint8Array) {
				if (!active() || pcm.length < 640 || pcm.length > 896000 || pcm.length % 2) return null;
				const result = await proc.request("C", pcm);
				if (!active() || !result) return null;
				return result.state === "final"
					? { language: result.language, text: result.text }
					: { language: "?", text: "" };
			},
		};
	}
	return {
		acquire,
		async close() {
			closed = true;
			worker?.stop();
			await Promise.all(retiring);
		},
	};
}
