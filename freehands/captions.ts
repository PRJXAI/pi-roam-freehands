import type { Route } from "./calls.ts";

type Speaker = "user" | "assistant";

// External calls produce chat quotes, never agent input. Codex and Realtime
// have final events. Live supplies only timed fragments, one stream per speaker.
export function captions(
	protocol: Route["protocol"],
	decline: (id: string) => void,
	post: (speaker: Speaker, text: string) => void,
	ended: () => void,
) {
	const pending = { user: "", assistant: "" };
	const until = { user: 0, assistant: 0 };
	const timers: Partial<Record<Speaker, ReturnType<typeof setTimeout>>> = {};
	const seen = new Set<string>();
	let closed = false;

	function duplicate(key: string) {
		if (key.length > 550 || seen.has(key)) return true;
		if (seen.size >= 4096) seen.delete(seen.values().next().value!);
		seen.add(key);
		return false;
	}
	function flush(who: Speaker) {
		clearTimeout(timers[who]);
		const text = pending[who].trim();
		pending[who] = "";
		if (text) post(who, text);
	}
	function finish(save: boolean) {
		if (closed) return;
		closed = true;
		for (const who of ["user", "assistant"] as const) {
			if (save) flush(who);
			else clearTimeout(timers[who]);
		}
	}
	function final(who: unknown, key: unknown, text: unknown) {
		if (
			(who !== "user" && who !== "assistant") ||
			typeof key !== "string" ||
			!key ||
			key.length > 512 ||
			typeof text !== "string" ||
			!text.trim()
		)
			return;
		if (text.length > 32000) return ended();
		if (!duplicate(`${who}:${key}`)) post(who, text.trim());
	}
	function event(e: Record<string, unknown>) {
		if (closed) return;
		const type = e.type;
		if (type === "error" || type === "session.closed") return ended();
		if (protocol === "codex") {
			const turn = e.turn as Record<string, unknown> | undefined;
			if (type === "turn.done") final(turn?.role, turn?.id, turn?.transcript);
			return;
		}
		if (protocol === "realtime") {
			if (type === "conversation.item.input_audio_transcription.completed") final("user", e.item_id, e.transcript);
			if (type === "response.audio_transcript.done" || type === "response.output_audio_transcript.done")
				final("assistant", e.item_id, e.transcript);
			return;
		}
		if (type === "session.delegation.created") {
			const d = e.delegation as Record<string, unknown> | undefined;
			if (
				d?.target === "client" &&
				typeof d.id === "string" &&
				d.id &&
				d.id.length <= 256 &&
				!duplicate(`task:${d.id}`)
			)
				decline(d.id);
			return;
		}
		if (type !== "session.input_transcript.delta" && type !== "session.output_transcript.delta") return;
		const who = type === "session.input_transcript.delta" ? "user" : "assistant";
		if (typeof e.start_ms !== "number" || typeof e.end_ms !== "number" || typeof e.delta !== "string" || !e.delta)
			return;
		if (typeof e.event_id === "string" && e.event_id && duplicate(`event:${e.event_id}`)) return;
		if (e.start_ms - until[who] >= 1600) flush(who);
		until[who] = e.end_ms;
		if (pending[who].length + e.delta.length > 32000) return ended();
		pending[who] += e.delta;
		clearTimeout(timers[who]);
		if (!closed) timers[who] = setTimeout(() => flush(who), 1600);
	}
	return { event, finish };
}
