import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { type Ctx, contribute, defineFacet, type PiRoamPrincipal, withTicks } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { type ApiProfile, audioSdp, negotiate, readProfiles } from "./api.ts";
import { Calls, type Route } from "./calls.ts";
import { codexOffer, codexPath } from "./codex.ts";
import { SPEECH, speechService } from "./native.ts";
import { localSpeech } from "./whisper.ts";

// Advisory only: never set volume or request microphone/accessibility access.
// A fixed local query, no arguments from the page, no transcript or raw volume.
function outputMuted(signal: AbortSignal): Promise<boolean> {
	if (process.platform !== "darwin" || signal.aborted) return Promise.resolve(false);
	return new Promise((resolve) => {
		execFile(
			"/usr/bin/osascript",
			["-e", "set v to get volume settings", "-e", "return (output muted of v) or ((output volume of v) is 0)"],
			{ signal, env: {}, timeout: 1500, maxBuffer: 512, killSignal: "SIGKILL" },
			(err, output) => resolve(!err && output.trim() === "true"),
		);
	});
}

// Holds are shared across pages of one owner. Always use the origin admitted
// on this method call, never a URL supplied by the page.
function here(ctx: Ctx<PiRoamPrincipal>, runtime: ServerRuntime) {
	const port = runtime.listening()?.port;
	return (
		port !== undefined &&
		ctx.principal?.kind === "person" &&
		(ctx.admittedOrigin === `http://localhost:${port}` || ctx.admittedOrigin === `http://127.0.0.1:${port}`)
	);
}

// Pin the entire public profile, including the endpoint path, without
// exposing the path to the page. ApiProfile never contains its key.
function revision(profile: ApiProfile) {
	return createHash("sha256").update(JSON.stringify(profile)).digest("hex");
}

const codexRoute: Route = { id: "codex", protocol: "codex", model: "ChatGPT", origin: "Codex", revision: "v3" };
function apiRoute(p: ApiProfile): Route {
	return { id: p.id, protocol: p.protocol, model: p.model, origin: new URL(p.baseUrl).origin, revision: revision(p) };
}
function matches(a: Route, b: Route) {
	return (
		a.id === b.id &&
		a.protocol === b.protocol &&
		a.origin === b.origin &&
		a.model === b.model &&
		a.revision === b.revision
	);
}

function routes() {
	const routes: Route[] = [];
	if (codexPath()) routes.push(codexRoute);
	try {
		routes.push(...readProfiles().map(apiRoute));
		return { routes, invalid: false };
	} catch {
		return { routes, invalid: true };
	}
}

export default defineFacet((host) => {
	// Bind cleanup to this server facet, never to the browser or a session worker.
	const native = speechService();
	contribute(host, SPEECH, (self) => {
		self.open(
			async () => native,
			(service) => service.close(),
		);
	});
	host.serve(
		Calls,
		(params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			async function allowed(ctx: Ctx<PiRoamPrincipal>) {
				if (!here(ctx, runtime.value)) return false;
				try {
					const choice = await ctx.get(ConversationChoice, params);
					const chat = await ctx.get(AgentConversation, params);
					return (
						!ctx.abortSignal?.aborted &&
						choice.archived.value === false &&
						withTicks(chat, "read", "send")?.view.value != null
					);
				} catch {
					return false;
				}
			}
			type Call = {
				id: string;
				page: string;
				speech?: ReturnType<typeof localSpeech> | Exclude<ReturnType<typeof native.acquire>, string | undefined>;
				output?: { probe: Promise<boolean>; started: number };
				abort: AbortController;
				timer: ReturnType<typeof setTimeout>;
			};
			let current: Call | undefined;
			function close() {
				const call = current;
				current = undefined;
				if (call) {
					clearTimeout(call.timer);
					call.abort.abort();
				}
			}
			function find(id: string, ctx: Ctx<PiRoamPrincipal>) {
				if (here(ctx, runtime.value) && current?.id === id && current.page === ctx.incarnation) return current;
				return undefined;
			}
			function reserve(id: string, ctx: Ctx<PiRoamPrincipal>, timeout = 25000) {
				const abort = new AbortController();
				const cancel = () => {
					if (current?.abort === abort) close();
				};
				const call: Call = { id, page: ctx.incarnation, abort, timer: setTimeout(cancel, timeout) };
				current = call;
				ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
				return { abort, cancel, call };
			}
			async function retained(call: Call, ctx: Ctx<PiRoamPrincipal>) {
				const ok = await allowed(ctx);
				if (current !== call) return false;
				if (!ok) close();
				return ok;
			}
			self.open(async () => true, close);
			return {
				list: async (_args, ctx) => ((await allowed(ctx)) ? routes() : { routes: [], invalid: false }),
				listen: async ({ id }, ctx) => {
					if (!(await allowed(ctx))) return "blocked" as const;
					if (current) return "busy" as const;
					const { abort, cancel, call } = reserve(id, ctx, 50000);
					try {
						const lease = native.acquire(abort.signal, cancel);
						if (typeof lease === "string") {
							cancel();
							return lease;
						}
						const speech = lease ?? localSpeech(abort.signal, cancel);
						if (!speech || !(await speech.ready) || !(await allowed(ctx)) || abort.signal.aborted) {
							cancel();
							return "unavailable" as const;
						}
						call.speech = speech;
						clearTimeout(call.timer);
						call.timer = setTimeout(cancel, 18000);
						return lease ? ("rust" as const) : ("ready" as const);
					} catch {
						cancel();
						return "unavailable" as const;
					} finally {
						ctx.abortSignal?.removeEventListener("abort", cancel);
					}
				},
				outputMuted: async ({ id }, ctx) => {
					const call = find(id, ctx);
					// Advisory only: cancelling this check must not end a live lease.
					if (!call?.speech || !(await allowed(ctx)) || current !== call) return false;
					const now = Date.now();
					if (!call.output || now - call.output.started > 2000)
						call.output = { started: now, probe: outputMuted(call.abort.signal) };
					return (await call.output.probe) && (await allowed(ctx)) && current === call;
				},
				feed: async ({ id, pcm }, ctx) => {
					const call = find(id, ctx);
					if (!call?.speech || !("feed" in call.speech) || !(await retained(call, ctx))) return null;
					const answer = await call.speech.feed(pcm);
					if (!answer || current !== call || ctx.abortSignal?.aborted) return null;
					if (answer.state === "final" && !(await retained(call, ctx))) return null;
					return answer;
				},
				transcribe: async ({ id, pcm }, ctx) => {
					const call = find(id, ctx);
					if (!call?.speech || !(await retained(call, ctx))) return null;
					const text = await call.speech.decode(pcm);
					return text && (await retained(call, ctx)) ? text : null;
				},
				start: async ({ id, route, offer }, ctx) => {
					if (!(await allowed(ctx))) return { kind: "blocked" } as const;
					if (current) return { kind: "busy" } as const;
					if (!audioSdp(offer)) return { kind: "provider" } as const;
					const { abort, cancel, call } = reserve(id, ctx);
					try {
						let answer: string;
						if (route.protocol === "codex") {
							const path = codexPath();
							if (!path || !matches(route, codexRoute)) throw new Error("codex");
							answer = await codexOffer(path, offer, abort.signal, cancel);
						} else {
							const profile = readProfiles().find((p) => p.id === route.id);
							if (!profile || !matches(route, apiRoute(profile))) throw new Error("config");
							answer = await negotiate(profile, offer, abort.signal);
						}
						if (abort.signal.aborted || !(await allowed(ctx)) || abort.signal.aborted) throw new Error("blocked");
						clearTimeout(call.timer);
						call.timer = setTimeout(cancel, 18000);
						return { kind: "ok", answer } as const;
					} catch (e) {
						cancel();
						const code = e instanceof Error ? e.message : "provider";
						switch (code) {
							case "blocked":
							case "auth":
							case "rate":
							case "config":
							case "codex":
							case "timeout":
								return { kind: code } as const;
							default:
								return { kind: "provider" } as const;
						}
					} finally {
						ctx.abortSignal?.removeEventListener("abort", cancel);
					}
				},
				check: async ({ id }, ctx) => {
					const call = find(id, ctx);
					if (!call || !(await retained(call, ctx))) return false;
					clearTimeout(call.timer);
					call.timer = setTimeout(close, 18000);
					return true;
				},
				end: async ({ id }, ctx) => {
					if (find(id, ctx)) close();
					return null;
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
});
