import { Button, Composer, IconButton, Stack } from "@earendil-works/elanor-react";
import { type ParamsOf, type PersonId, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Access,
	CloseIcon,
	type ConversationView,
	ErrorLine,
	KeyboardIcon,
	PickRow,
	Popover,
	RowList,
	StopCircleIcon,
	useAction,
	useHeld,
	useMessages,
	usePopup,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { HostNeedsSeparateBar } from "@earendil-works/pi-roam/v1/web/chrome";
import {
	type Attach,
	type AttachReport,
	type ComposerButtonProps,
	ComposerParts,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ComponentProps,
	type MouseEvent,
	type Ref,
	useCallback,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Calls, type Route } from "./calls.ts";
import { captions } from "./captions.ts";
import { messages } from "./messages.ts";
import type { Meter } from "./microphone.ts";
import { connectPeer, type Peer } from "./peer.ts";
import type { Recording } from "./recording.ts";
import { busy } from "./reply.ts";
import { Review } from "./review.tsx";
import { type SessionPhase, type SessionProblem, sessionCall } from "./session.ts";
import styles from "./voice.module.css";

const failures = {
	blocked: "unavailable",
	busy: "callBusy",
	auth: "callAuth",
	rate: "callRate",
	config: "callConfig",
	codex: "callCli",
	provider: "callFailed",
	timeout: "callFailed",
	capture: "callCapture",
	network: "callFailed",
	playback: "callPlayback",
	unsupported: "callWebrtc",
} as const;

type Phase = SessionPhase | "ready" | "callActive" | "resuming";
type Problem =
	| "outputMuted"
	| "playback"
	| "noFiles"
	| "offline"
	| SessionProblem
	| (typeof failures)[keyof typeof failures]
	| "chatFailed";
type Active = {
	stop: (problem?: Problem) => void;
	end: () => void;
	local?: ReturnType<typeof sessionCall>;
	peer?: Peer;
	valid: (value?: readonly unknown[]) => boolean;
};

// Each audio icon is sized by its IconButton or status.
function Mic({ off = false }: { off?: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
		>
			<rect x="9" y="2" width="6" height="13" rx="3" />
			<path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
			{off && <path d="M3 3l18 18" />}
		</svg>
	);
}

function Speaker() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
		</svg>
	);
}

function Skip() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="currentColor"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M6 6l9 6-9 6zM19 6v12" />
		</svg>
	);
}

// The last five input levels, sampled from the existing microphone node.
const bars = [3, 6, 9, 5, 2];
function Wave({ meter, timer = false }: { meter?: Ref<Meter>; timer?: boolean }) {
	const [levels, setLevels] = useState<number[]>([]);
	const [elapsed, setElapsed] = useState(0);
	useImperativeHandle(
		meter,
		() => (rms, seconds) => {
			setLevels((last) => [...last.slice(-4), Math.min(9, 1 + Math.round(17 * Math.sqrt(rms)))]);
			if (timer) setElapsed(Math.floor(seconds));
		},
		[timer],
	);
	function shape(heights: number[]) {
		return heights.map((h, i) => `M${2 + i * 4} ${10 - h}v${2 * h}`).join("");
	}
	return (
		<>
			<svg
				data-freehands-wave=""
				viewBox="0 0 20 20"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				aria-hidden="true"
			>
				<path className={levels.length ? styles.still : undefined} d={shape(bars)} />
				{levels.length > 0 && <path className={styles.moving} d={shape(levels)} />}
			</svg>
			{timer && (
				<span className={styles.timer} aria-hidden="true">
					0:{String(elapsed).padStart(2, "0")}
				</span>
			)}
		</>
	);
}

// One of Pi's composer buttons: an icon, named for assistive technology and on hover.
function Control({ label, ...props }: ComponentProps<typeof IconButton> & { label: string }) {
	return <IconButton density="default" hierarchy="tertiary" aria-label={label} title={label} {...props} />;
}

// A double click on Record or Live lands its second click on the icon that took its place.
function once(act: () => void) {
	return (e: MouseEvent) => {
		if (e.detail < 2) act();
	};
}

export function Live({
	where,
	params,
	sender,
	offline,
	view,
	person,
	focus,
}: {
	where: ComposerButtonProps["where"];
	params: ParamsOf<typeof Calls>;
	sender: Access<typeof AgentConversation, "send">;
	offline: boolean;
	view: ConversationView;
	person: PersonId;
	focus: () => void;
}) {
	const { t } = useMessages(messages);
	const service = useHeld(Calls, params, []);
	const engine = service.kind === "ready" ? service.held.plain : undefined;
	const { overlap } = useAction(engine);
	const chat = useAction(sender);
	const editor = Composer.useActions();
	const draft = Composer.useValue((v) => v);
	const popup = usePopup();
	const [list, setList] = useState<{ routes: readonly Route[]; invalid: boolean }>();
	const [id, select] = useState<string>();
	const [phase, setPhase] = useState<Phase>("ready");
	const [mode, setMode] = useState<"local" | "record" | "provider">("local");
	const local = mode !== "provider";
	const record = mode === "record";
	const meter = useRef<Meter>(null);
	const [canReplay, setCanReplay] = useState(false);
	const [clip, setClip] = useState<Recording>();
	const [files, setFiles] = useState<Attach>();
	// Registry items identify built-ins by folder ("files"), not their namespace.
	const part = useRegistry(ComposerParts)?.get("pi.files.attach");
	const Files = part?.plugin === "files" && part.value.slot === "attach" ? part.value.component : undefined;
	const [error, setError] = useState<Problem>();
	const [pair, setPair] = useState("");
	const app = useRegistry(HostNeedsSeparateBar);
	// A routing hint, not authorization. The server independently requires
	// a paired sign-in and the helper checks the foreground Mac app.
	const mac = app === true && navigator.platform.startsWith("Mac") && window.top === window;
	const active = useRef<Active | null>(null);
	const bar = useRef<HTMLFieldSetElement>(null);
	const back = useRef<HTMLButtonElement>(null);
	// A focused playback button can disappear on its own (e.g. at the
	// end of a reply). Keep keyboard focus, including Escape, in Live.
	const playbackButton = useCallback((button: HTMLButtonElement | null) => {
		if (button)
			return () => {
				if (document.activeElement === button) back.current?.focus({ preventScroll: true });
			};
	}, []);
	const alert = useId();
	const idle = phase === "ready";
	const choosing = popup.open && idle && !error;
	const focusExit = !idle && !(record && (phase === "recording" || phase === "review"));
	const report = useCallback((result: AttachReport) => {
		if (result.kind === "none") return active.current?.stop("noFiles");
		setFiles(result.kind === "attach" ? result.attach : undefined);
	}, []);
	useLayoutEffect(() => {
		if (!record || idle) return;
		const call = active.current;
		if (!Files) return call?.stop("noFiles");
		// Never move an in-flight note to a different machine or attacher.
		if (files) return () => call?.stop("noFiles");
	}, [Files, files, idle, record]);
	const route = list?.routes.find((r) => r.id === id);
	useLayoutEffect(() => {
		if (!engine || offline || !choosing) return;
		let disposed = false;
		setList(undefined);
		void overlap((ctx) => engine.list({}, ctx)).then((result) => {
			if (disposed) return;
			if (result.kind !== "done") return setError("unavailable");
			setList(result.value);
			select((previous) => previous ?? result.value.routes[0]?.id);
		});
		return () => {
			disposed = true;
		};
	}, [engine, overlap, offline, choosing]);

	useLayoutEffect(() => {
		if (!engine) return;
		function leave() {
			active.current?.stop();
		}
		function hidden() {
			if (document.hidden) leave();
		}
		document.addEventListener("visibilitychange", hidden);
		window.addEventListener("pagehide", leave);
		return () => {
			document.removeEventListener("visibilitychange", hidden);
			window.removeEventListener("pagehide", leave);
			leave();
		};
	}, [engine]);
	useLayoutEffect(() => {
		if (offline) active.current?.stop("offline");
	}, [offline]);
	// Pi closes every popup when the page goes back, as a narrow window's drawer does to close. A review stays.
	useLayoutEffect(() => {
		if (clip && !popup.open) popup.onOpenChange(true);
	}, [clip, popup]);
	useLayoutEffect(() => {
		const call = active.current;
		if (!call) return;
		if (!call.valid(draft)) return call.stop();
		call.local?.update(view);
	}, [view, draft]);
	useLayoutEffect(() => {
		if (focusExit) back.current?.focus({ preventScroll: true });
	}, [focusExit]);

	// A failure opens above the icons, where the provider choices and the review open too.
	function raise(problem: Problem) {
		setError(problem);
		popup.onOpenChange(true);
	}
	function start(target: "live" | "record" | Route, event?: MouseEvent) {
		const note = target === "record";
		const external = typeof target === "string" ? undefined : target;
		if (!engine || active.current || chat.pending || offline || document.hidden || !navigator.onLine) return;
		if (!external && mac && (!event?.isTrusted || !document.hasFocus())) return;
		if (note && !Files) return raise("noFiles");
		if (target === "live" && busy(view)) return raise("waitAgent");
		const service = engine;
		const id = uuidv7();
		setError(undefined);
		popup.onOpenChange(false);
		setMode(note ? "record" : external ? "provider" : "local");
		setPhase("loading");
		editor.blur();
		const original = editor.getValue();
		let heartbeat: ReturnType<typeof setTimeout>;
		let signaling = !external;
		let probe = 0;
		function speakers(current: number) {
			void overlap((ctx) => service.outputMuted({ id }, withAbortSignal(AbortSignal.timeout(2500), ctx))).then(
				(result) => {
					if (current !== probe || !call.valid()) return;
					if (result.kind === "done" && result.value) raise("outputMuted");
				},
			);
		}
		let finish: ((save: boolean) => void) | undefined;
		const call: Active = {
			stop,
			end() {
				finish?.(true);
				stop();
			},
			valid(current = editor.getValue()) {
				if (active.current !== call || document.hidden || !navigator.onLine) return false;
				return current.length === original.length && current.every((v, i) => v === original[i]);
			},
		};
		active.current = call;
		function stop(problem?: Problem) {
			if (active.current !== call) return;
			active.current = null;
			finish?.(false);
			clearTimeout(heartbeat);
			call.local?.close();
			call.peer?.close();
			if (signaling) void overlap((ctx) => service.end({ id }, withAbortSignal(AbortSignal.timeout(2000), ctx)));
			setCanReplay(false);
			setClip(undefined);
			setFiles(undefined);
			setPair("");
			setPhase("ready");
			setError(problem);
			popup.onOpenChange(problem !== undefined);
		}
		async function check() {
			if (active.current !== call) return;
			if (!call.valid()) return stop();
			heartbeat = setTimeout(() => stop("callFailed"), 6000);
			const result = await overlap((ctx) => service.check({ id }, withAbortSignal(AbortSignal.timeout(5000), ctx)));
			if (active.current !== call) return;
			clearTimeout(heartbeat);
			if (result.kind !== "done" || !result.value) return stop("callFailed");
			heartbeat = setTimeout(check, 5000);
		}
		function ready() {
			heartbeat = setTimeout(check, 5000);
		}
		if (!external) {
			try {
				call.local = sessionCall({
					id,
					person,
					view,
					sender,
					engine: service,
					mac: mac ? setPair : undefined,
					invoke: overlap,
					submit: chat.overlap,
					meter: (level, seconds) => meter.current?.(level, seconds),
					...(note
						? {
								review: (recording: Recording) => {
									setClip(recording);
									setPhase("review");
								},
							}
						: {}),
					ready,
					allowed: call.valid,
					set(next, replay = false) {
						if (active.current !== call) return;
						setCanReplay(replay);
						setPhase(next);
						if (note) return;
						++probe;
						if (next === "playback") return raise("playback");
						popup.onOpenChange(false);
						setError(undefined);
						if (next === "speaking" || (next === "listening" && !replay)) speakers(probe);
					},
					fail: stop,
				});
			} catch {
				stop("callCapture");
			}
			return;
		}
		// The separate WebRTC providers answer themselves. Post captions as
		// plain quotes, never as agent inputs or structured mentions.
		let posting = 0;
		function post(speaker: "user" | "assistant", text: string) {
			if (!call.valid()) return;
			if (posting >= 8) return stop("chatFailed");
			posting++;
			const label = speaker === "user" ? t("chatMic") : t("callAssistant");
			const requestId = uuidv7();
			void chat
				.overlap((ctx) =>
					sender.submit(
						{ parts: [`Live · ${label}: ${text}`], to: "people", whenBusy: "followUp", requestId },
						withAbortSignal(AbortSignal.timeout(10000), ctx),
					),
				)
				.then((result) => {
					posting--;
					if (result.kind !== "done") {
						if (active.current === call) stop("chatFailed");
						else raise("chatFailed");
					}
				});
		}
		const receive = captions(
			external.protocol,
			(delegation_id) => {
				call.peer?.send({
					type: "session.commentary.append",
					event_id: uuidv7(),
					delegation_id,
					content: "No Pi task sent. Explain in the caller's language that they can use Talk to Pi instead.",
				});
			},
			post,
			() => stop("callFailed"),
		);
		finish = receive.finish;
		let failure: Problem = "callFailed";
		call.peer = connectPeer({
			protocol: external.protocol,
			async negotiate(offer, signal) {
				signaling = true;
				const result = await overlap((ctx) =>
					service.start({ id, route: external, offer }, withAbortSignal(signal, ctx)),
				);
				if (result.kind === "done" && result.value.kind === "ok" && !signal.aborted) {
					ready();
					return result.value.answer;
				}
				if (result.kind === "done" && result.value.kind !== "ok") failure = failures[result.value.kind];
				throw new Error("negotiation");
			},
			ready: () => {
				if (active.current === call) setPhase("callActive");
			},
			failed: (reason) => stop(reason === "network" ? failure : failures[reason]),
			event: receive.event,
		});
	}

	function choose() {
		setError(undefined);
		popup.onOpenChange(true);
	}
	function status(now: Exclude<Phase, "ready">) {
		const name = t(now === "resuming" ? "loading" : now);
		const more = now === "recording" ? "noteHelp" : now === "listening" || now === "hearing" ? "pause" : undefined;
		return more ? `${name} · ${t(more)}` : name;
	}
	function label(r: Route) {
		return r.protocol === "codex" ? t("callCodex") : `${r.id} · ${r.model}`;
	}
	function text() {
		active.current?.end();
		focus();
	}
	// Only Send, Discard, Escape or leaving ends a review. A press outside keeps the note.
	function dismiss(_open: boolean, details?: { readonly event: Event; readonly reason?: string }) {
		if (!clip) popup.onOpenChange(false, details);
		else if (details?.reason === "escape-key") text();
	}
	const disabled = !engine || chat.pending || offline;
	const note = offline
		? "offline"
		: service.kind === "failed" || service.kind === "unavailable"
			? "unavailable"
			: chat.pending
				? "chatSaving"
				: undefined;
	const why = note && t(note);
	const help = `${t("help")} ${t("options")}`;
	const panel = clip ? "review" : error ? "problem" : "options";
	const panels = {
		review: { "data-freehands-review": "", "aria-label": t("review"), initialFocus: false, finalFocus: false },
		problem: { "data-freehands-problem": "", "aria-labelledby": alert, initialFocus: false, finalFocus: false },
		options: { "data-freehands-settings": "" },
	};
	return (
		<fieldset
			ref={bar}
			className={styles.bar}
			data-freehands-mode={idle ? "text" : "audio"}
			aria-label={idle ? "Freehands" : t(record ? "record" : local ? "talk" : "live")}
			onKeyDown={(e) => {
				// Taken before Pi's composer, whose Escape stops the agent.
				if (e.key !== "Escape" || (idle && !popup.open)) return;
				e.preventDefault();
				e.stopPropagation();
				if (idle || (popup.open && error)) popup.onOpenChange(false);
				else text();
			}}
		>
			{idle ? (
				<>
					<Control
						data-freehands-record=""
						label={t("record")}
						title={why ?? `${t("record")} · ${t("noteHelp")}`}
						aria-description={why ?? t("noteHelp")}
						disabled={disabled}
						onClick={(e) => start("record", e)}
					>
						<Mic />
					</Control>
					<Control
						data-freehands-voice=""
						label={`${t("liveMode")} · ${t("pause")} · ${t("talk")}`}
						title={why ?? `${t("talk")} · ${t("pause")}. ${help}`}
						aria-description={why ?? help}
						disabled={disabled}
						onClick={(e) => start("live", e)}
						onContextMenu={(e) => {
							e.preventDefault();
							choose();
						}}
						onKeyDown={(e) => {
							if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
							e.preventDefault();
							choose();
						}}
					>
						<Wave />
					</Control>
					<output className={styles.hidden}>{why}</output>
				</>
			) : (
				<>
					{record && Files && <Files where={where} report={report} />}
					<output className={styles.state} data-phase={phase} title={status(phase)}>
						{pair ? (
							<strong className={styles.timer}>
								<span className={styles.hidden}>{t("pair")} </span>
								{pair}
							</strong>
						) : phase === "loading" || phase === "resuming" || phase === "transcribing" || phase === "waiting" ? (
							<WorkingMark working />
						) : phase === "review" ? (
							<Mic />
						) : (
							<Wave key={phase === "muted" ? "muted" : "running"} meter={meter} timer={record} />
						)}
						<span className={styles.hidden}>{t(phase === "resuming" ? "loading" : phase)}</span>
					</output>
					{phase === "recording" && (
						<Control
							autoFocus
							data-freehands-stop=""
							semantic="information"
							label={t("finish")}
							onClick={once(() => active.current?.local?.finish())}
						>
							<StopCircleIcon />
						</Control>
					)}
					{(phase === "callActive" || phase === "listening" || phase === "hearing" || phase === "unclear") && (
						<Control
							data-freehands-mute=""
							label={t("mute")}
							onClick={() => {
								const call = active.current;
								setPhase("muted");
								call?.local?.mute();
								call?.peer?.mute();
							}}
						>
							<Mic />
						</Control>
					)}
					{(phase === "muted" || phase === "resuming") && (
						<Control
							data-freehands-resume=""
							semantic="negative"
							label={t("resume")}
							disabled={phase === "resuming"}
							focusableWhenDisabled
							onClick={async (event) => {
								const call = active.current;
								if (call?.local && mac && (!event.isTrusted || !document.hasFocus())) return;
								if (!call || !call.valid()) return;
								if (call.local) return call.local.resume();
								setPhase("resuming");
								await call.peer?.resume();
								if (active.current === call) setPhase("callActive");
							}}
						>
							<Mic off />
						</Control>
					)}
					{canReplay && (
						<Control
							ref={playbackButton}
							data-freehands-replay=""
							label={t("replay")}
							onClick={once(() => active.current?.local?.replay())}
						>
							<Speaker />
						</Control>
					)}
					{(phase === "speaking" || phase === "playback") && (
						<Control
							ref={playbackButton}
							data-freehands-skip=""
							label={t("skip")}
							onClick={once(() => active.current?.local?.skip())}
						>
							<Skip />
						</Control>
					)}
					{!clip && (
						<Control
							ref={back}
							data-freehands-hangup=""
							semantic={local ? "neutral" : "negative"}
							label={t(record ? "discard" : local ? "text" : "stopCall")}
							onClick={once(text)}
						>
							{record ? <CloseIcon /> : local ? <KeyboardIcon /> : <StopCircleIcon />}
						</Control>
					)}
				</>
			)}
			{/* Keyed: a review that ends never fades out as the provider choices. */}
			<Popover.Root key={panel} popup={{ ...popup, open: popup.open || !!clip, onOpenChange: dismiss }}>
				<Popover.Portal>
					<Popover.Positioner side="top" align="end" sideOffset={8} anchor={bar}>
						<Popover.Popup
							className={styles.panel}
							// Pi keeps a press on a composer button from moving the focus. Here words select.
							onMouseDown={(e) => e.stopPropagation()}
							{...panels[panel]}
						>
							{clip && active.current?.local && (
								<Review clip={clip} attach={files} send={active.current.local.sendNote} done={text} />
							)}
							{panel === "options" && (
								<>
									<Stack direction="row" align="center" gap="auto">
										<Popover.Title>{t("live")}</Popover.Title>
										<Popover.Close render={<IconButton hierarchy="tertiary" aria-label={t("close")} />}>
											<CloseIcon />
										</Popover.Close>
									</Stack>
									<Popover.Description data-selectable="">{t("separate")}</Popover.Description>
									{!list ? (
										<WorkingMark working />
									) : list.routes.length ? (
										<RowList>
											<PickRow
												data={{ "data-freehands-routes": "" }}
												label={t("routes")}
												presentation="dropdown"
												value={id ?? ""}
												options={list.routes.map((r) => ({ value: r.id, label: label(r) }))}
												onPick={list.routes.length > 1 || !route ? select : undefined}
											/>
										</RowList>
									) : (
										<p>{t("noRoutes")}</p>
									)}
									{list?.invalid && <ErrorLine text={t("callConfig")} />}
									{route && (
										<>
											{route.protocol !== "codex" && (
												<p data-selectable="">
													{route.origin} · {route.protocol}
												</p>
											)}
											<p data-selectable="">
												{t("callNotice")} {route.protocol === "codex" && t("codexNotice")}
											</p>
											<p data-selectable="">{t("chatNotice")}</p>
											<Button
												data-freehands-call=""
												type="button"
												disabled={disabled}
												onClick={() => start(route)}
											>
												{t("startCall")}
											</Button>
										</>
									)}
								</>
							)}
							{error && (
								<div id={alert}>
									<ErrorLine text={t(error)} />
								</div>
							)}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</fieldset>
	);
}
