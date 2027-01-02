import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { liveInstructions } from "./instructions.ts";

// The CLI owns its normal sign-in. Never read an account file, attach to a
// running desktop thread, or resolve an executable from a workspace or page.
export function codexPath() {
	if (process.env.CODEX_HOME && !isAbsolute(process.env.CODEX_HOME)) return undefined;
	for (const file of [join(homedir(), ".local/bin/codex"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex"]) {
		try {
			accessSync(file, constants.X_OK);
			return file;
		} catch {
			/* Optional installation. */
		}
	}
	return undefined;
}

export function codexOffer(executable: string, offer: string, signal: AbortSignal, ended: () => void) {
	const cwd = mkdtempSync(join(tmpdir(), "freehands-call-"));
	const child = spawn(
		executable,
		[
			"app-server",
			"--listen",
			"stdio://",
			"--disable",
			"shell_tool",
			"--disable",
			"hooks",
			"--disable",
			"memories",
			"--disable",
			"multi_agent",
			"--disable",
			"apps",
			"--disable",
			"plugins",
			"--disable",
			"browser_use",
			"--disable",
			"image_generation",
		],
		{
			cwd,
			stdio: ["pipe", "pipe", "ignore"],
			env: {
				HOME: homedir(),
				CODEX_HOME: process.env.CODEX_HOME,
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				TMPDIR: tmpdir(),
				LANG: "en_US.UTF-8",
			},
		},
	);
	const answer = Promise.withResolvers<string>();
	let thread: string | undefined;
	let accepted = false;
	let started = false;
	let sdp = "";
	let closed = false;
	function send(message: unknown) {
		if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
	}
	function close() {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", close);
		answer.reject(new Error("codex"));
		if (thread) send({ id: 5, method: "thread/realtime/stop", params: { threadId: thread } });
		child.stdin.end();
		setTimeout(() => child.kill(), 1000).unref();
		setTimeout(() => child.kill("SIGKILL"), 3000).unref();
		ended();
	}
	child.once("error", close);
	child.stdin.once("error", close);
	child.stdout.once("error", close);
	child.once("close", () => {
		close();
		try {
			rmdirSync(cwd);
		} catch {
			/* Don't recursively delete unexpected files. */
		}
	});
	signal.addEventListener("abort", close, { once: true });
	createInterface({ input: child.stdout })
		.once("error", close)
		.on("line", (line) => {
			if (closed) return;
			try {
				const { method, id, result, error, params } = JSON.parse(line);
				if (method && id !== undefined) {
					// No shell, tool, approval, sign-in or permission request may be
					// accepted by this voice bridge.
					send({ id, error: { code: -32601, message: "Not available in voice" } });
					return close();
				}
				if (error) return close();
				if (id === 1) {
					send({ method: "initialized" });
					send({ id: 2, method: "account/read", params: { refreshToken: false } });
				} else if (id === 2) {
					if (result?.account?.type !== "chatgpt") return close();
					send({
						id: 3,
						method: "thread/start",
						params: {
							ephemeral: true,
							modelProvider: "openai",
							allowProviderModelFallback: false,
							runtimeWorkspaceRoots: [],
							environments: [],
							sandbox: "read-only",
							approvalPolicy: "untrusted",
							useSearchMcp: false,
							baseInstructions: "You are a conversational voice assistant. Do not execute actions or use tools.",
							developerInstructions:
								"This call does not have access to the Pi conversation. Do not claim to execute Pi actions.",
							config: { web_search: "disabled" },
						},
					});
				} else if (id === 3) {
					if (
						result?.thread?.ephemeral !== true ||
						typeof result.thread.id !== "string" ||
						result.modelProvider !== "openai" ||
						result.sandbox?.type !== "readOnly" ||
						result.sandbox.networkAccess !== false ||
						result.approvalPolicy !== "untrusted"
					)
						return close();
					thread = result.thread.id;
					send({
						id: 4,
						method: "thread/realtime/start",
						params: {
							threadId: thread,
							version: "v3",
							outputModality: "audio",
							includeStartupContext: false,
							transport: { type: "webrtc", sdp: offer },
							prompt: liveInstructions,
						},
					});
				} else if (id === 4) accepted = true;
				else if (thread && params?.threadId === thread) {
					if (method === "thread/realtime/started") {
						if (params.version !== "v3") return close();
						started = true;
					} else if (method === "thread/realtime/sdp") {
						if (typeof params.sdp !== "string" || !params.sdp.startsWith("v=0") || params.sdp.length > 65536)
							return close();
						sdp = params.sdp;
					} else if (
						method === "thread/realtime/error" ||
						method === "thread/realtime/closed" ||
						method === "error"
					)
						return close();
				}
				if (accepted && started && sdp) answer.resolve(sdp);
			} catch {
				close();
			}
		});
	if (signal.aborted) close();
	else
		send({
			id: 1,
			method: "initialize",
			params: {
				clientInfo: { name: "freehands", title: "Pi Freehands", version: "1.7.0" },
				capabilities: { experimentalApi: true },
			},
		});
	return answer.promise;
}
