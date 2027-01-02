import assert from "node:assert/strict";
import { chmod, rm, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, ROOT_CONVERSATION, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Calls } from "../freehands/calls.ts";
import { speechService } from "../freehands/native.ts";
import { fixture } from "./speech-fixture.ts";

const frame = (n = 0) => new Uint8Array([n, 0]);
function open(service: ReturnType<typeof speechService>, fail = () => {}) {
	const ctrl = new AbortController();
	const lease = service.acquire(ctrl.signal, fail);
	assert.ok(lease && typeof lease !== "string");
	return { ...lease, end: () => ctrl.abort() };
}
it("holds an exclusive warm worker, resets speech across calls, rejects late and oversized frames, unloads idle", async (t) => {
	const { home, starts } = await fixture(t);
	const service = speechService(home, 100);
	t.after(() => service.close());
	const live = open(service);
	assert.ok(await live.ready);
	assert.equal(
		service.acquire(new AbortController().signal, () => {}),
		"busy",
	);
	assert.deepEqual(await live.feed(frame()), { state: "quiet" });
	assert.deepEqual(await live.feed(frame()), { state: "hearing" });
	assert.equal(await live.feed(new Uint8Array(32770)), null);
	assert.equal(await live.feed(new Uint8Array(1)), null);
	assert.deepEqual(await live.feed(new Uint8Array()), { state: "reset" });
	assert.deepEqual(await live.feed(frame()), { state: "quiet" });
	live.end();
	const note = open(service);
	assert.ok(await note.ready);
	assert.equal(await live.feed(frame()), null);
	assert.deepEqual(await note.feed(frame()), { state: "quiet" });
	assert.deepEqual(await note.feed(frame(5)), { state: "final", language: "en", text: "Hello!" });
	assert.deepEqual(await note.decode(new Uint8Array(896000)), { language: "en", text: "Hello!" });
	assert.equal(await note.decode(new Uint8Array(896002)), null);
	assert.equal((await starts()).length, 1);
	note.end();
	await delay(250);
	assert.ok(await open(service).ready);
	assert.equal((await starts()).length, 2);
});
it("retires interrupted workers, drops delayed results, restarts only after a new gesture and reaps on unload", async (t) => {
	const { home, starts } = await fixture(t);
	const service = speechService(home);
	t.after(() => service.close());
	const live = open(service);
	assert.ok(await live.ready);
	const output = live.feed(frame(3));
	live.end();
	assert.equal(await output, null);
	for (const n of [1, 2, 4]) {
		let failures = 0;
		const next = open(service, () => {
			failures++;
		});
		assert.ok(await next.ready);
		assert.equal(await next.feed(frame(n)), null);
		assert.equal(failures, 1);
	}
	const last = open(service);
	assert.ok(await last.ready);
	const pending = last.feed(frame(3));
	await service.close();
	assert.equal(await pending, null);
	const pids = await starts();
	assert.equal(pids.length, 5);
	for (const pid of pids) assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
});
it("kills a service that stops responding, including one ignoring termination", async (t) => {
	const { home, starts } = await fixture(t);
	const service = speechService(home);
	t.after(() => service.close());
	const live = open(service);
	assert.ok(await live.ready);
	const output = live.feed(frame(6));
	await delay(125);
	assert.equal(await live.feed(frame()), null);
	await service.close();
	assert.equal(await output, null);
	const [pid] = await starts();
	assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
});
it("does not execute an untrusted program, accept another protocol or fall back on a damaged native installation", async (t) => {
	const { home, exe } = await fixture(t, "wrong.service");
	const service = speechService(home);
	t.after(() => service.close());
	assert.equal(await open(service).ready, false);
	await chmod(exe, 0o777);
	assert.throws(() => open(service), /unsafe service/);
	await chmod(exe, 0o700);
	await writeFile(exe, "changed");
	assert.throws(() => open(service), /program mismatch/);
	await rm(exe);
	assert.throws(() => open(service));
});
it("only the starting page can feed audio; remote and local engine state end together", async (t) => {
	const { home, starts } = await fixture(t);
	const old = process.env.HOME;
	process.env.HOME = home;
	t.after(() => {
		if (old) process.env.HOME = old;
		else delete process.env.HOME;
	});
	const server = await testServer({ plugins: ["./freehands"] }, ctx);
	try {
		const by = await owner(server, ctx);
		const store = await thingsStore(server.host, ctx);
		const session = sessionOf(
			await store.makeWorkspace(
				{
					workspace: store.pi,
					kind: SessionWorkspace.name,
					name: "Voice",
					input: { shared: true },
					by: { kind: "person", person: by.person },
				},
				ctx,
			),
		);
		const params = { session, conversation: ROOT_CONVERSATION };
		const first = await server.client(by, ctx);
		const second = await server.client(by, ctx);
		const id = uuidv7();
		await first.root(async (c) => {
			const service = await c.get(Calls, params);
			assert.equal(await service.feed({ id, pcm: frame() }, c), null);
			assert.equal(await service.outputMuted({ id }, c), false);
			await assert.rejects(starts(), { code: "ENOENT" });
			assert.equal(await service.listen({ id }, c), "rust");
			await second.root(async (d) => {
				const another = await d.get(Calls, params);
				assert.equal(await another.outputMuted({ id }, d), false);
				assert.equal(await another.feed({ id, pcm: frame() }, d), null);
				assert.equal(await another.feed({ id, pcm: new Uint8Array() }, d), null);
				await another.end({ id }, d);
			}, ctx);
			assert.deepEqual(await service.feed({ id, pcm: frame() }, c), { state: "quiet" });
			assert.equal(await service.feed({ id: uuidv7(), pcm: frame() }, c), null);
			assert.deepEqual(await service.feed({ id, pcm: frame(5) }, c), {
				state: "final",
				language: "en",
				text: "Hello!",
			});
			await service.end({ id }, c);
			assert.equal(await service.outputMuted({ id }, c), false);
			assert.equal(await service.feed({ id, pcm: frame() }, c), null);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.stop(ctx);
	}
	const [pid] = await starts();
	assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
});
