// Opt-in local regression benchmark. A real, isolated Pi server, no agent
// submissions or microphone. Report post-endpoint costs, never transcript text.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, ROOT_CONVERSATION, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Calls } from "../freehands/calls.ts";

const [english, italian, rounds = "2"] = process.argv.slice(2);
if (!english || !italian || !/^[1-9][0-9]?$/.test(rounds))
	throw new Error("Provide two generated mono 16kHz S16LE files (English, Italian), then optional round count.");
const samples = await Promise.all(
	[english, italian].map(async (path) => {
		const bytes = await readFile(path);
		assert.ok(bytes.length >= 640 && bytes.length <= 896000 && bytes.length % 2 === 0);
		return new Uint8Array(bytes);
	}),
);
const server = await testServer({ plugins: ["./freehands"] }, ctx);
const now = () => performance.now();
const frames: number[] = [],
	last: number[] = [],
	decode: number[] = [],
	starts: number[] = [];
function timing(label: string, values: number[]) {
	values.sort((a, b) => a - b);
	const percentile = (p: number) => Number(values[Math.ceil(p * values.length) - 1].toFixed(3));
	console.log(label, { count: values.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) });
}
try {
	const by = await owner(server, ctx);
	const store = await thingsStore(server.host, ctx);
	const session = sessionOf(
		await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Local speech benchmark",
				input: { shared: true },
				by: { kind: "person", person: by.person },
			},
			ctx,
		),
	);
	const client = await server.client(by, ctx);
	await client.root(async (c) => {
		const calls = await c.get(Calls, { session, conversation: ROOT_CONVERSATION });
		for (let round = 0; round < Number(rounds); round++) {
			const id = uuidv7();
			const begin = now();
			assert.equal(await calls.listen({ id }, c), "rust");
			starts.push(now() - begin);
			let heartbeat = now();
			for (const [i, sample] of samples.entries()) {
				const pcm = new Uint8Array(sample.length + 2 * 32000);
				pcm.set(sample);
				const decodeStart = now();
				const clip = await calls.transcribe({ id, pcm: sample }, c);
				decode.push(now() - decodeStart);
				assert.ok(clip?.text && clip.language === (i ? "it" : "en"), "unexpected clip result");
				let count = 0;
				const start = now();
				for (let offset = 0; offset + 320 <= pcm.length; offset += 320) {
					const delay = start + offset / 32 - now();
					if (delay > 0) await sleep(delay);
					if (now() - heartbeat > 5000) {
						assert.ok(await calls.check({ id }, c));
						heartbeat = now();
					}
					const sent = now();
					const got = await calls.feed({ id, pcm: pcm.subarray(offset, offset + 320) }, c);
					const elapsed = now() - sent;
					assert.ok(got && (got.state === "quiet" || got.state === "hearing" || got.state === "final"));
					if (got.state === "final") {
						last.push(elapsed);
						assert.ok(got.text && got.language === clip.language, "unexpected streamed result");
						count++;
					} else frames.push(elapsed);
				}
				assert.equal(count, 1);
			}
			await calls.end({ id }, c);
		}
	}, ctx);
	console.log("Cold ready ms", Number(starts.shift()?.toFixed(2)));
	if (starts.length) timing("Warm ready ms", starts);
	timing("Full clip decode ms", decode);
	timing("10 ms audio frame round trip ms", frames);
	timing("Endpoint frame to final result ms (excludes pause)", last);
	assert.deepEqual(server.errors, []);
} finally {
	await server.stop(ctx);
}
