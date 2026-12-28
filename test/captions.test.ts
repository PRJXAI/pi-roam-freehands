import assert from "node:assert/strict";
import { it } from "node:test";
import { captions } from "../freehands/captions.ts";

function collector(protocol: Parameters<typeof captions>[0]) {
	const posts: string[] = [];
	const tap = captions(
		protocol,
		() => {},
		(speaker, text) => posts.push(speaker + text),
		() => tap.finish(false),
	);
	return { ...tap, posts };
}

it("posts only finalized Realtime speech; drop duplicate, interim, function and late events", () => {
	const { posts, event, finish } = collector("realtime");
	event({ type: "conversation.item.input_audio_transcription.delta", item_id: "u", delta: "incorrect partial" });
	event({ type: "response.output_audio_transcript.delta", item_id: "v", delta: "partial" });
	event({ type: "response.function_call_arguments.done", item_id: "task", arguments: "must not run" });
	assert.deepEqual(posts, []);
	for (let n = 0; n < 2; n++) {
		event({ type: "conversation.item.input_audio_transcription.completed", item_id: "u", transcript: "Ciao!" });
		event({ type: "response.output_audio_transcript.done", item_id: "v", transcript: "Buongiorno." });
	}
	event({ type: "response.audio_transcript.done", item_id: "v", transcript: "duplicate alias" });
	event({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Ciao!" });
	finish(true);
	event({ type: "response.output_audio_transcript.done", item_id: "late", transcript: "late" });
	assert.deepEqual(posts, ["userCiao!", "assistantBuongiorno.", "userCiao!"]);
});
it("groups interleaved Live fragments and drains only unsaved words once at End", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { posts, event, finish } = collector("live");
	const part = {
		type: "session.input_transcript.delta",
		event_id: "first",
		start_ms: 0,
		end_ms: 200,
		delta: "Qual è",
	};
	event(part);
	event(part);
	event({ ...part, event_id: "second", start_ms: 200, end_ms: 400, delta: " il totale?" });
	event({ type: "session.delegation.created", delegation: { id: "task", target: "client", input: "not a caption" } });
	t.mock.timers.tick(1300);
	event({
		...part,
		type: "session.output_transcript.delta",
		event_id: "third",
		start_ms: 450,
		end_ms: 500,
		delta: "Sei.",
	});
	assert.deepEqual(posts, []);
	t.mock.timers.tick(300);
	assert.deepEqual(posts, ["userQual è il totale?"]);
	finish(true);
	finish(true);
	t.mock.timers.tick(10000);
	assert.deepEqual(posts, ["userQual è il totale?", "assistantSei."]);
});
it("drops partial captions on interrupted calls and ignores later notifications", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { posts, event, finish } = collector("live");
	const part = { type: "session.input_transcript.delta", start_ms: 100, end_ms: 300, delta: "partial" };
	event(part);
	finish(false);
	event(part);
	t.mock.timers.tick(2000);
	assert.deepEqual(posts, []);
});
