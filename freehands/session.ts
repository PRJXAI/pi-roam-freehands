import { type PersonId, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { Access, Action, ConversationView, PlainAccess } from "@earendil-works/pi-roam/v1/web";
import type { Attach, AttachResult } from "@earendil-works/pi-roam/v1/web/transcript";
import type { Calls, Recognition } from "./calls.ts";
import { type Meter, type MicError, microphone } from "./microphone.ts";
import { type Recording, waveFile } from "./recording.ts";
import { busy, reply, type Turn } from "./reply.ts";
import { canSpeak, speak, spokenText } from "./speech.ts";

export type SessionPhase =
	| "loading"
	| "recording"
	| "review"
	| "listening"
	| "hearing"
	| "transcribing"
	| "waiting"
	| "speaking"
	| "playback"
	| "muted"
	| "unclear";
export type SessionProblem =
	| MicError
	| "localMissing"
	| "nativeInput"
	| "callBusy"
	| "unavailable"
	| "waitAgent"
	| "unconfirmed"
	| "noReply"
	| "notSent"
	| "tooShort";
export interface SessionOptions {
	id: string;
	person: PersonId;
	engine: PlainAccess<typeof Calls>;
	sender: Access<typeof AgentConversation, "send">;
	invoke: Action["overlap"];
	submit: Action["overlap"];
	view: ConversationView;
	meter: Meter;
	// Only supplied by the Mac app on an explicit composer gesture.
	mac?: (pair: string) => void;
	review?: (recording: Recording) => void;
	ready: () => void;
	allowed: () => boolean;
	set: (phase: SessionPhase, canReplay?: boolean) => void;
	fail: (problem: SessionProblem) => void;
}

// Only microphone audio is transcribed; the native chat owns the entire
// conversation. Never ask a second assistant to reinterpret a command.
export function sessionCall(options: SessionOptions) {
	const { id, person, engine, sender, invoke, submit, allowed, fail } = options;
	const abort = new AbortController();
	const { signal } = abort;
	let view = options.view;
	let waiting: (Turn & { progress: number; until: number }) | undefined;
	let cancelSpeech: (() => void) | undefined;
	let deadline: ReturnType<typeof setTimeout>;
	let speechLanguage = "";
	let last = "";
	let phase: SessionPhase | undefined;
	let resumeAfterReset = false;
	let clip: Recording | undefined;
	let sending = false;
	let landed: Extract<AttachResult, { kind: "landed" }> | undefined;
	let wake: Promise<WakeLockSentinel | undefined> | undefined;
	let backlog: Uint8Array | undefined;
	let queued = 0;
	let feeding = false;
	let resetting = false;
	const webMic = () => microphone(decode, heard, fail, !!options.review, options.meter);
	let mic = options.mac ? undefined : webMic();
	let native = false;
	let request: "mute" | "replay" | "finish" | undefined;
	function set(next: SessionPhase) {
		phase = next;
		options.set(next, !!last && (next === "listening" || next === "playback"));
	}
	function heard() {
		if (phase !== "hearing") {
			last = "";
			set("hearing");
		}
	}
	function valid() {
		return !signal.aborted && allowed();
	}
	// Best effort while Live is active, including during long replies.
	// A request still pending on mute or close must release on arrival.
	async function keepAwake() {
		try {
			return await navigator.wakeLock?.request("screen");
		} catch {
			return undefined;
		}
	}
	function releaseScreen() {
		void wake?.then((lock) => lock?.release()).catch(() => {});
		wake = undefined;
	}
	function listen(unclear = false) {
		if (!valid()) return;
		if (busy(view)) return fail("waitAgent");
		if (resetting) {
			resumeAfterReset = true;
			return;
		}
		if (native && !unclear) {
			void runNative();
			return;
		}
		set(unclear ? "unclear" : "listening");
		mic?.resume();
	}
	function update(next: ConversationView) {
		view = next;
		if (!waiting || !valid()) return;
		const answer = reply(view, waiting);
		if (answer === undefined) {
			// A tool run can take longer than five minutes. Only newly committed
			// entries extend the wait, never rerenders or streaming drafts.
			const newest = view.entries.at(-1)?.id ?? 0;
			if (waiting.progress < 0 || (newest > waiting.progress && busy(view))) {
				waiting.progress = newest;
				clearTimeout(deadline);
				deadline = setTimeout(() => fail("noReply"), Math.min(300_000, waiting.until - Date.now()));
			}
			return;
		}
		waiting = undefined;
		clearTimeout(deadline);
		if (!answer) return fail("noReply");
		last = spokenText(answer);
		if (!last) return listen();
		play();
	}
	// Keep only this call's latest matching answer. Playback never touches
	// submit. A missing voice leaves the mic paused, with Retry and Skip.
	function play() {
		resumeAfterReset = false;
		clearTimeout(deadline);
		set("speaking");
		const cancel = speak(last, speechLanguage, (ok) => {
			cancelSpeech = undefined;
			if (!valid()) return;
			if (ok) listen();
			else {
				set("playback");
				deadline = setTimeout(() => fail("quiet"), 90000);
			}
		});
		if (phase === "speaking" && valid()) cancelSpeech = cancel;
	}
	function recognize(next: Recognition) {
		if (next.state === "hearing") heard();
		else if (next.state === "unclear") listen(true);
		else if (next.state === "long") fail("long");
		else if (next.state === "final") {
			queued = 0;
			mic?.pause();
			void send(next.text, next.language);
		} else if (next.state !== "quiet") fail("localMissing");
	}

	// Serialize native commands. A user action wins over a simultaneous
	// recognition result. No playback or review until Core Audio has stopped.
	async function runNative() {
		if (!valid()) return;
		if (!document.hasFocus()) return fail("nativeInput");
		set("loading");
		let action: "start" | "pause" | "read" | "finish" = "start";
		try {
			while (valid()) {
				const next = action;
				const answer = await invoke((ctx) => engine.capture({ id, action: next }, withAbortSignal(signal, ctx)));
				if (!valid()) return;
				if (answer.kind !== "done" || !answer.value) return fail("nativeInput");
				const out = answer.value;
				if (out.state === "quietLimit") return fail("quiet");
				if (out.state === "clip") {
					if (!options.review) return fail("nativeInput");
					// A stopped recording can never re-arm. Keep edits on window blur.
					window.removeEventListener("blur", leftWindow);
					request = undefined;
					return void decode(out.pcm);
				}
				if (out.state === "paused") {
					const replay = request === "replay";
					request = undefined;
					if (replay) play();
					else set("muted");
					return;
				}
				if (out.state === "started") {
					if (!options.review) wake ??= keepAwake();
					set(options.review ? "recording" : "listening");
				} else if (out.state === "frame" && !request) {
					options.meter(out.level, out.seconds);
					if (!options.review) recognize(out.result);
					if (out.result.state === "final" || out.result.state === "long") return;
				}
				action = request === "finish" ? "finish" : request ? "pause" : "read";
			}
		} catch {
			if (valid()) fail("nativeInput");
		}
	}
	function interrupt(next: NonNullable<typeof request>) {
		request = next;
		releaseScreen();
		set("loading");
	}
	// One feed at a time. Coalesce only what arrived during the previous
	// round trip; never skip samples or splice a transcript across a gap.
	async function feed(chunk: Uint8Array) {
		if (!backlog || !valid()) return;
		if (chunk.length) {
			if (queued + chunk.length > backlog.length) return fail("callCapture");
			backlog.set(chunk, queued);
			queued += chunk.length;
		} else {
			// Muting invalidates an outstanding result. A reset must follow it,
			// and the track stays disabled until that reset is acknowledged.
			queued = 0;
			resumeAfterReset = false;
			resetting = true;
		}
		if (feeding) return;
		feeding = true;
		while ((queued || resetting) && valid()) {
			const size = Math.min(queued, 32768);
			const pcm = backlog.slice(0, size);
			if (queued > size) backlog.copyWithin(0, size, queued);
			queued -= size;
			const result = await invoke((ctx) => engine.feed({ id, pcm }, withAbortSignal(signal, ctx)));
			if (!valid()) return;
			if (result.kind !== "done" || !result.value) return fail("localMissing");
			const next = result.value;
			if (resetting) {
				if (size) continue;
				if (next.state !== "reset") return fail("localMissing");
				resetting = false;
				if (resumeAfterReset) listen();
			} else recognize(next);
		}
		feeding = false;
	}
	async function decode(pcm: Uint8Array) {
		if (!valid()) return;
		if (options.review) {
			mic?.close();
			if (pcm.length < 640) return fail("tooShort");
		}
		set("transcribing");
		const result = await invoke((ctx) => engine.transcribe({ id, pcm }, withAbortSignal(signal, ctx)));
		if (!valid()) return;
		if (result.kind !== "done" || !result.value) return fail("localMissing");
		const { text, language } = result.value;
		if (options.review) {
			clip = { pcm, transcript: text };
			options.review(clip);
			return;
		}
		if (!text) return listen(language === "?");
		return send(text, language);
	}
	async function send(text: string, language: string) {
		if (!text.trim() || text.trimStart().startsWith("/") || !/^[a-z]{2,3}$/.test(language)) return fail("notSent");
		if (busy(view)) return fail("waitAgent");
		last = "";
		const turn = {
			conversationId: view.conversation.id,
			after: view.entries.at(-1)?.id ?? view.before ?? 0,
			person,
			text,
		};
		set("waiting");
		const requestId = uuidv7();
		const sent = await submit((ctx) =>
			sender.submit(
				{ parts: [text], to: "agent", whenBusy: "followUp", requestId },
				withAbortSignal(AbortSignal.timeout(15000), ctx),
			),
		);
		if (!valid()) return;
		if (sent.kind !== "done") return fail("unconfirmed");
		speechLanguage = language;
		waiting = { ...turn, progress: -1, until: Date.now() + 1_800_000 };
		update(view);
	}
	async function authorized() {
		const checked = await invoke((ctx) => engine.check({ id }, withAbortSignal(signal, ctx)));
		return valid() && checked.kind === "done" && checked.value;
	}
	// The click authorizes exactly this attachment and transcript, never the draft.
	// Keep the landed file across retry. The call's UUID also deduplicates an
	// uncertain submit; the review freezes edits after that point.
	async function sendNote(attach: Attach, text: string, current: () => boolean) {
		if (!clip || sending || !valid() || !text.trim() || text.trimStart().startsWith("/")) return "notSent" as const;
		sending = true;
		try {
			if (busy(view)) return "waitAgent" as const;
			if (!(await authorized()) || !current()) return "unavailable" as const;
			if (!landed) {
				const result = await attach.upload(
					waveFile(clip.pcm),
					() => {},
					AbortSignal.any([signal, AbortSignal.timeout(30000)]),
				);
				if (result.kind !== "landed") return "uploadFailed" as const;
				landed = result;
			}
			if (!valid() || !current() || !(await authorized()) || !current()) return "unavailable" as const;
			if (busy(view)) return "waitAgent" as const;
			const parts = [text, "\n", landed.mention];
			const sent = await submit((ctx) =>
				sender.submit(
					{ parts, to: "agent", whenBusy: "followUp", requestId: id },
					withAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(15000)]), ctx),
				),
			);
			return sent.kind === "done" ? undefined : ("unconfirmed" as const);
		} catch {
			return landed ? ("unconfirmed" as const) : ("uploadFailed" as const);
		} finally {
			sending = false;
		}
	}
	function leftWindow() {
		if (valid()) fail("nativeInput");
	}
	async function start() {
		// Prime the local voice list from the press, not on page load.
		try {
			if (!options.review && canSpeak()) window.speechSynthesis.getVoices();
		} catch {
			// A temporary voice service failure must not block capture.
		}
		const begun = await invoke((ctx) => engine.listen({ id, mac: !!options.mac }, withAbortSignal(signal, ctx)));
		if (!valid()) return;
		if (begun.kind !== "done" || begun.value === "blocked") return fail("unavailable");
		if (begun.value === "device") return fail("nativeInput");
		if (typeof begun.value === "object") {
			if (!options.mac) return fail("nativeInput");
			native = true;
			const { pair } = begun.value;
			if (pair) {
				options.mac(pair);
				// Paint the comparison code before presenting a native sheet.
				await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			}
			if (!valid()) return;
			if (!document.hasFocus()) return fail("nativeInput");
			const ok = await invoke((ctx) =>
				engine.authorize({ id, record: !!options.review }, withAbortSignal(signal, ctx)),
			);
			if (!valid()) return;
			options.mac("");
			if (ok.kind !== "done" || !ok.value) return fail("nativeInput");
			// A system permission sheet can temporarily take focus. Never
			// start in a different window or continue after changing apps.
			if (!document.hasFocus()) {
				await new Promise<void>((resolve) => {
					const done = () => {
						clearTimeout(timeout);
						window.removeEventListener("focus", done);
						resolve();
					};
					const timeout = setTimeout(done, 500);
					window.addEventListener("focus", done);
				});
				if (!valid()) return;
			}
			window.addEventListener("blur", leftWindow, { signal });
			options.ready();
			return runNative();
		}
		if (begun.value !== "ready" && begun.value !== "rust")
			return fail(begun.value === "busy" ? "callBusy" : "localMissing");
		// Four seconds of mono PCM16 absorb a busy local decoder. Record
		// always uses a single transcribe call at Stop, even with Rust.
		if (begun.value === "rust" && !options.review) backlog = new Uint8Array(4 * 32000);
		options.ready();
		mic ??= webMic();
		await mic.start(backlog ? feed : undefined);
		if (!valid()) return;
		if (backlog) wake = keepAwake();
		set(options.review ? "recording" : "listening");
	}
	void start().catch(() => {
		if (valid()) fail("callCapture");
	});
	return {
		update,
		finish() {
			if (native && phase === "recording") interrupt("finish");
			else mic?.finish();
		},
		sendNote,
		close() {
			if (signal.aborted) return;
			abort.abort();
			waiting = undefined;
			last = "";
			backlog = undefined;
			releaseScreen();
			clearTimeout(deadline);
			mic?.close();
			cancelSpeech?.();
		},
		mute() {
			if (options.review) return;
			if (native) return interrupt("mute");
			if (!mic?.pause()) return;
			releaseScreen();
			set("muted");
			if (backlog) void feed(new Uint8Array());
		},
		resume() {
			if (phase !== "muted" || !valid()) return;
			if (backlog) wake ??= keepAwake();
			listen();
		},
		replay() {
			if (!last || !valid() || (phase !== "playback" && phase !== "listening")) return;
			if (busy(view)) return fail("waitAgent");
			// Pause before speaking and invalidate any in-flight recognition.
			// Resume only after *both* playback and the decoder reset finish.
			if (native && phase === "listening") return interrupt("replay");
			if (mic?.pause() && backlog) void feed(new Uint8Array());
			play();
		},
		skip() {
			if (phase === "playback") {
				clearTimeout(deadline);
				return listen();
			}
			if (!cancelSpeech) return;
			cancelSpeech();
			cancelSpeech = undefined;
			deadline = setTimeout(() => listen(), 350);
		},
	};
}
