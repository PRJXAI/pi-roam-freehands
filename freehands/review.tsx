import { Button, TextArea } from "@earendil-works/elanor-react";
import { ArrowUpwardIcon, CloseIcon, ErrorLine, StopCircleIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Attach } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import { preview, type Recording } from "./recording.ts";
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
	function stop(ok = true) {
		playback.current?.();
		playback.current = undefined;
		setPlaying(false);
		if (!ok) setError("callPlayback");
	}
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
		<div className={styles.review}>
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
					{t(playing ? "stopPlay" : "play")} · 0:{String(Math.ceil(clip.pcm.length / 32000)).padStart(2, "0")}
				</Button>
				<Button
					type="button"
					hierarchy="secondary"
					data-freehands-hangup=""
					iconStart={<CloseIcon />}
					onClick={done}
				>
					{t("discard")}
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
		</div>
	);
}
