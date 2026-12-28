import assert from "node:assert/strict";
import { it } from "node:test";
import { AssistantEntry, CompactionEntry, ResetEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { busy, reply } from "../freehands/reply.ts";
import { spokenText } from "../freehands/speech.ts";

const person = ids.person("speaker");
const turn = { after: 3, conversationId: 1, person, text: "My question" };
const author = { kind: "person", person, name: "Speaker" } as const;
const draft = inputDraft(author, turn.text, []);
const input = { id: 4, conversationId: 1, ...draft.entry, model: [{ role: "user", content: draft.content }] };
const answer = {
	id: 7,
	conversationId: 1,
	kind: AssistantEntry.kind,
	model: [
		{
			role: "assistant",
			stopReason: "stop",
			content: [
				{ type: "thinking", thinking: "Not audible" },
				{ type: "text", text: "The answer" },
			],
		},
	],
};

function view(entries: unknown[], docs = {}) {
	return { conversation: { id: 1 }, entries, docs } as unknown as ConversationView;
}

const step = {
	...answer,
	id: 5,
	model: [
		{
			role: "assistant",
			stopReason: "toolUse",
			content: [{ type: "text", text: "Progress" }, { type: "toolCall" }],
		},
	],
};
const result = {
	id: 6,
	conversationId: 1,
	kind: ToolResultEntry.kind,
	model: [{ role: "toolResult", content: [{ type: "text", text: "Tool output" }] }],
};

it("speaks only a matching committed answer, never history, thoughts, tools or live output", () => {
	const rows = [{ ...answer, id: 3 }, input, step, result];
	assert.equal(reply(view(rows.slice(0, 1)), turn), undefined);
	assert.equal(reply(view(rows, { "pi.live": { run: {}, generation: { message: "stream" } } }), turn), undefined);
	assert.equal(reply(view([...rows, answer]), turn), "The answer");
	assert.equal(reply(view(rows), turn), null);
});

it("uses committed entry order, not colliding timestamps, and reads only Codex final text parts", () => {
	const text = (words: string, phase: string) => ({
		type: "text",
		text: words,
		textSignature: JSON.stringify({ v: 1, id: `msg_${words.length}`, phase }),
	});
	const message = {
		role: "assistant",
		provider: "openai-codex",
		model: "gpt-6.3-astra",
		stopReason: "stop",
		timestamp: 12345,
	};
	const progress = text("Checking", "commentary");
	const note = { ...answer, id: 5, model: [{ ...message, content: [progress] }] };
	const content = [
		progress,
		{ type: "thinking", thinking: "Private" },
		text("One.", "final_answer"),
		text("Two.", "final_answer"),
	];
	const thought = { ...answer, id: 6, model: [{ ...message, content: [{ type: "thinking", thinking: "Private" }] }] };
	const final = { ...answer, model: [{ ...message, content }] };
	assert.equal(reply(view([input, note]), turn), null);
	assert.equal(reply(view([input, note, thought, final]), turn), "One.\n\nTwo.");
});

it("survives a retry and a compaction carrying a user-role summary without speaking either or chat context", () => {
	const chat = inputDraft(author, turn.text, [], undefined, { messages: 1, text: "Chat digest" });
	const question = { ...input, ...chat.entry, model: [{ role: "user", content: chat.content }] };
	const retry = { ...answer, id: 5, model: [{ ...answer.model[0], stopReason: "error" }] };
	const summary = {
		id: 6,
		conversationId: 1,
		kind: CompactionEntry.kind,
		head: 4,
		data: { reason: "overflow" },
		model: [{ role: "user", content: [{ type: "text", text: "Summary" }] }],
	};
	const rows = [question, retry];
	assert.equal(reply(view(rows, { "pi.live": { run: {}, generation: { retry: {} } } }), turn), undefined);
	assert.equal(reply(view([...rows, summary, answer]), turn), "The answer");
	assert.equal(reply(view([question, summary]), turn), null);
});

it("follows a long run across rolling windows only while every intervening entry was covered", () => {
	const active = { ...turn };
	const run = { "pi.live": { run: { first: 4, inputs: [1] } } };
	const tools = Array.from({ length: 154 }, (_, i) => ({ ...(i % 2 ? result : step), id: 5 + i }));
	const first = view([input, ...tools.slice(0, 99)], run);
	const second = { ...view(tools.slice(50, 150), run), before: ids.entry(54) };
	const end = { ...view([...tools.slice(101), { ...answer, id: 159 }]), before: ids.entry(105) };
	assert.equal(reply(first, active), undefined);
	assert.equal(reply(second, active), undefined);
	assert.equal(reply(end, { ...turn }), null, "a different turn has no proof of the missing input");
	assert.equal(reply(end, active), "The answer");
	assert.equal(reply(first, active), undefined);
	assert.equal(reply(end, active), null, "a missed window could contain another input");
	assert.equal(reply(first, active), undefined);
	const overlap = view([
		{ ...input, id: 104 },
		{ ...answer, id: 105 },
	]);
	assert.equal(reply({ ...overlap, before: ids.entry(103) }, active), null);
});

it("fails closed on a different speaker, overlapping input, missing window, errors and other conversations", () => {
	for (const entries of [
		[{ ...input, data: { author: { kind: "person", person: "other" } } }, answer],
		[input, { ...input, id: 5 }, answer],
		[input, { ...input, kind: UserEntry.kind, id: 5 }, answer],
		[input, { id: 5, conversationId: 1, kind: "another.input", model: [{ role: "user" }] }, answer],
		[{ ...input, data: { author, mentions: [{ blocks: 0 }] } }, answer],
		[input, { ...answer, conversationId: 2 }],
		[input, { ...answer, model: [{ ...answer.model[0], stopReason: "error" }] }],
		[answer],
	])
		assert.equal(reply(view(entries), turn), null);
	assert.equal(reply(view([input, answer]), { ...turn, conversationId: 2 }), null);
	assert.equal(reply(view([input, answer]), { ...turn, text: "Something different" }), null);
	assert.equal(reply({ ...view([answer]), before: ids.entry(5) }, turn), null);
});

it("waits while there is queued work and rejects a failed, reset, interrupted or ambiguous turn", () => {
	const entries = [input, answer];
	for (const docs of [
		{ "pi.inbox": { items: [{}] } },
		{ "pi.live": { run: {} } },
		{ "pi.live": { generation: { message: answer.model[0] } } },
	]) {
		assert.ok(busy(view(entries, docs)));
		assert.equal(reply(view(entries, docs), turn), undefined);
	}
	assert.equal(reply(view(entries, { "pi.live": { runFailure: {} } }), turn), null);
	assert.equal(reply(view([...entries, { id: 8, conversationId: 1, kind: ResetEntry.kind }]), turn), null);
	assert.equal(reply(view([...entries, { ...answer, id: 8 }]), turn), null);
	for (const stopReason of ["length", "aborted", "pending", "deferred"]) {
		assert.equal(reply(view([input, { ...answer, model: [{ ...answer.model[0], stopReason }] }]), turn), null);
	}
});

it("omits fenced code, formatting and raw link targets from spoken prose", () => {
	assert.equal(
		spokenText("## Notes\nSee **[this](https://example.org)**.\n```ts\nlet n = 2\n```\nDone."),
		"Notes See this. Done.",
	);
	assert.equal(spokenText("~~~js\nconsole.log('no')"), "");
	assert.equal(spokenText("Here\n>   ````ts\n> inner\n> ```\n> ~~~\n> still code\n> ````\nEnd"), "Here End");
	assert.equal(spokenText("1. ```bash\n   echo no\n   ```\nAfter"), "After");
});
