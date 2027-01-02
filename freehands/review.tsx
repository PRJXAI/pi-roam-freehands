import { Button, Chip, TextArea } from "@earendil-works/elanor-react";
import {
	ArrowUpwardIcon,
	DescriptionIcon,
	ErrorLine,
	Popover,
	StopCircleIcon,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import type { Attach } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import { preview, type Recording, VOICE_FILE } from "./recording.ts";
import type { sessionCall } from "./session.ts";
import styles from "./voice.module.css";

type Send = ReturnType<typeof sessionCall>["sendNote"];

export function Review({
	clip,
	attach,
	send,
	done,
}: {
	clip: Recording;
	attach: Attach | undefined;
	send: Send;
	done: () => void;
}) {
	const { t } = useMessages(messages);
	// Keep the edits, send lock and retry state with the local attachment,
	// not the popover. Pi would upload immediately on editor.attach().
	const popup = usePopup();
	const duration = `0:${String(Math.ceil(clip.pcm.length / 32000)).padStart(2, "0")}`;
	const label = `${VOICE_FILE} · ${duration} · ${t("review")} · ${t("sendNote")}`;
	const remove = `${t("discard")} ${VOICE_FILE}`;
	const [text, edit] = useState(clip.transcript);
	const [playing, setPlaying] = useState(false);
	const [pending, setPending] = useState(false);
	const [frozen, freeze] = useState(false);
	const [error, setError] = useState<Awaited<ReturnType<Send>> | "callPlayback">();
	const playback = useRef<(() => void) | undefined>(undefined);
	const target = useRef(attach);
	const locked = useRef(false);
	useLayoutEffect(() => {
		target.current = attach;
		return () => {
			target.current = undefined;
			playback.current?.();
		};
	}, [attach]);
	const stop = useCallback((ok = true) => {
		playback.current?.();
		playback.current = undefined;
		setPlaying(false);
		if (!ok) setError("callPlayback");
	}, []);
	useLayoutEffect(() => {
		if (!popup.open && playback.current) stop();
	}, [popup.open, stop]);
	function play() {
		if (playing) return stop();
		try {
			setPlaying(true);
			playback.current = preview(clip.pcm, stop);
		} catch {
			stop(false);
		}
	}
	const command = text.trimStart().startsWith("/");
	const disabled = !attach || command || !text.trim() || pending;
	async function share() {
		if (!attach || disabled || locked.current) return;
		locked.current = true;
		setPending(true);
		stop();
		const issue = await send(attach, text.trim(), () => target.current === attach);
		if (target.current !== attach) return;
		if (!issue) return done();
		if (issue === "unconfirmed") freeze(true);
		locked.current = false;
		setPending(false);
		setError(issue);
	}
	return (
		<Popover.Root popup={popup}>
			<Chip.Root
				data-freehands-attachment=""
				data-phase="review"
				variant="soft"
				semantic={error ? "warning" : "neutral"}
				onKeyDown={(e) => {
					if (e.key !== "Escape") return;
					e.stopPropagation();
					if (popup.open) popup.onOpenChange(false);
					else done();
				}}
			>
				<Popover.Trigger
					autoFocus
					type="button"
					className={styles.file}
					data-freehands-open=""
					aria-label={label}
					title={label}
				>
					<Chip.Icon>
						<DescriptionIcon />
					</Chip.Icon>
					<Chip.Label>
						{VOICE_FILE} · {duration}
					</Chip.Label>
				</Popover.Trigger>
				<Chip.Remove
					type="button"
					data-freehands-hangup=""
					aria-label={remove}
					title={remove}
					onClick={(event) => {
						if (event.detail < 2) done();
					}}
				/>
			</Chip.Root>
			<Popover.Portal>
				<Popover.Positioner side="top" align="end" sideOffset={8}>
					<Popover.Popup
						className={styles.panel}
						data-freehands-review=""
						aria-label={t("review")}
						initialFocus={false}
						onMouseDown={(e) => e.stopPropagation()}
					>
						<TextArea
							aria-label={t("transcript")}
							autoComplete="off"
							spellCheck={false}
							data-freehands-transcript=""
							value={text}
							onValueChange={edit}
							maxLength={4096}
							rows={2}
							readOnly={pending || frozen}
							placeholder={t("missing")}
						/>
						<p data-selectable="" className={styles.hint}>
							{t("noteNotice")}
						</p>
						{command ? <ErrorLine text={t("notSent")} /> : error && <ErrorLine text={t(error)} />}
						<div className={styles.actions}>
							<Button
								type="button"
								hierarchy="tertiary"
								autoFocus
								data-freehands-play=""
								disabled={pending}
								onClick={play}
								iconStart={
									playing ? (
										<StopCircleIcon />
									) : (
										<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
											<path d="M4 2L14 8L4 14Z" />
										</svg>
									)
								}
							>
								{t(playing ? "stopPlay" : "play")} · {duration}
							</Button>
							<Button
								type="button"
								data-freehands-send=""
								pending={pending}
								iconStart={<ArrowUpwardIcon />}
								disabled={disabled}
								onClick={share}
							>
								{t("sendNote")}
							</Button>
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
