import { AssistantEntry, CompactionEntry, type PersonId, ResetEntry, UserEntry } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { AssistantMessage, ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-roam/v1/web";

export type Turn = { after: number; conversationId: number; person: PersonId; text: string };

export function busy(view: ConversationView) {
	const inbox = view.docs["pi.inbox"]?.items;
	const live = view.docs["pi.live"] as LiveState | undefined;
	return (
		!!(live?.run || live?.generation || live?.tools?.length || live?.nestedTools?.length) ||
		(Array.isArray(inbox) && inbox.length > 0)
	);
}

function matches(entry: EntryRecord, turn: Turn) {
	if (!entry.data || entry.model?.length !== 1) return false;
	const author = inputAuthor(entry);
	const message = entry.model[0];
	if (
		author?.kind !== "person" ||
		author.person !== turn.person ||
		inputMentions(entry).length !== 0 ||
		message.role !== "user" ||
		!Array.isArray(message.content)
	)
		return false;
	const parts = saidParts(message.content, entry);
	return parts.length === 1 && parts[0].type === "text" && parts[0].text === turn.text;
}

// Responses (including Codex) puts the output phase in pi-ai's v1 text signature.
// Other providers and older messages may have opaque signatures or none at all.
function phase(signature?: string) {
	if (!signature?.startsWith("{")) return;
	try {
		const value = JSON.parse(signature) as { v?: number; phase?: string };
		if (value.v === 1) return value.phase;
	} catch {
		return;
	}
}

function finalText(message: AssistantMessage) {
	// Durable commits failed attempts before a retry (including overflow compaction).
	if (message.stopReason === "error" || message.stopReason === "toolUse") return "";
	if (message.stopReason !== "stop" || !Array.isArray(message.content)) return null;
	const plain: string[] = [];
	const final: string[] = [];
	for (const part of message.content) {
		if (part.type === "toolCall") return "";
		if (part.type !== "text") continue;
		const kind = phase(part.textSignature);
		if (kind === "final_answer") final.push(part.text);
		else if (kind === undefined) plain.push(part.text);
	}
	return (final.length ? final : plain).join("\n\n").trim();
}

// The live window periodically drops its oldest entries. Remember only the checked
// prefix of this Turn, never the messages. An unseen gap could hide another input.
const checked = new WeakMap<Turn, number>();

// submit() confirms delivery, not a reply ID. Pass the same Turn on each update.
// Only immutable entry IDs order commits; provider timestamps can collide.
export function reply(view: ConversationView, turn: Turn): string | null | undefined {
	const conversationId = view.conversation.id;
	const prior = checked.get(turn);
	checked.delete(turn);
	if (turn.conversationId !== conversationId) return null;
	let start = turn.after;
	if (view.before !== undefined && view.before > start) {
		if (prior === undefined || view.before > prior) return null;
		start = prior;
	}
	let found = start !== turn.after;
	let through = start;
	let answer: string | null = "";
	for (const entry of view.entries) {
		if (entry.id <= start) continue;
		if (entry.id <= through || entry.conversationId !== conversationId || ResetEntry.is(entry) || UserEntry.is(entry))
			return null;
		if (entry.kind === INPUT_ENTRY) {
			if (found || !matches(entry, turn)) return null;
			found = true;
		} else if (AssistantEntry.is(entry)) {
			const message = entry.model?.[0];
			if (!found || answer || entry.model?.length !== 1 || message?.role !== "assistant") return null;
			answer = finalText(message);
			if (answer === null) return null;
		} else if (
			inputAuthor(entry) ||
			(!CompactionEntry.is(entry) && entry.model?.some((part) => part.role === "user" || part.role === "assistant"))
		) {
			// A compaction summary has role user but is not another speaker.
			return null;
		}
		// A completed answer must still be visible when the run settles.
		if (!answer) through = entry.id;
	}
	if (!found) return undefined;
	if (view.docs["pi.live"]?.runFailure) return null;
	if (!busy(view)) return answer || null;
	checked.set(turn, through);
	return undefined;
}
