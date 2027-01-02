import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	openPage,
	owner,
	ROOT_CONVERSATION,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { Calls } from "../freehands/calls.ts";
import { capture, device, MICROPHONE } from "../freehands/core-audio.ts";
import { fixture } from "./speech-fixture.ts";

// A synthetic pipe, never the installed microphone. Record command letters
// only (no comparison codes or samples); vary failure modes at startup.
async function mac(t: TestContext, mode = "normal") {
	const { home } = await fixture(t);
	const root = join(home, ".local/share/pi-roam-freehands", MICROPHONE);
	await mkdir(root);
	const path = join(root, MICROPHONE);
	const exe = `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$0.mjs"\n`;
	await writeFile(path, exe, { mode: 0o700 });
	await writeFile(`${path}.sha256`, createHash("sha256").update(exe).digest("hex"));
	await writeFile(
		`${path}.mjs`,
		`
import {appendFileSync} from "node:fs";
const mode=${JSON.stringify(mode)};
const send=data=>process.stdout.write(data);
const audio=Buffer.alloc(mode==="limit"?3203:645);
audio[0]=65;audio.writeUInt32LE(audio.length-5,1);
let timer,skip=0;
for await(const chunk of process.stdin){
	for(const op of chunk.toString()){
		if(skip){if(!/[0-9]/.test(op))process.exit(1);skip--;continue}
		if(op==="K")continue;
		appendFileSync(process.argv[1]+".events",op);
		if(op==="P"){skip=6;send(mode==="cancel"?"D":"Y")}
		if(op==="T")send(mode==="denied"?"D":"Y");
		if(op==="S"){
			send("R");
			if(mode==="revoked"){send("X");continue}
			if(mode==="malformed"){send(Buffer.from([65,3,0,0,0]));continue}
			if(mode==="overflow"){send(Buffer.concat(Array(64).fill(audio)));continue}
			timer=setInterval(()=>{send(audio.subarray(0,3));send(audio.subarray(3))},mode==="limit"?3:20);
		}
		if(op==="M"){clearInterval(timer);if(mode==="limit")send(audio);send("M")}
	}
}`,
	);
	const old = process.env.HOME;
	process.env.HOME = home;
	t.after(() => {
		if (old) process.env.HOME = old;
		else delete process.env.HOME;
	});
	return { home, pin: join(root, "paired"), events: () => readFile(`${path}.mjs.events`, "utf8") };
}

const identity = { dataDir: "test", person: "owner", origin: "http://localhost:1234", signIn: "fixture" };
for (const mode of ["cancel", "denied", "revoked", "malformed", "overflow", "stalled page"]) {
	it(`closes native capture on ${mode} without a WebKit retry`, async (t) => {
		const { home, pin, events } = await mac(t, mode);
		const endpoint = device(home, identity)!;
		const ctrl = new AbortController();
		t.after(() => ctrl.abort());
		const mic = capture(
			endpoint,
			{
				feed: async () => {
					throw new Error("unexpected decode");
				},
			},
			ctrl.signal,
			() => ctrl.abort(),
		);
		assert.equal(await mic.action("start"), null);
		const ok = await mic.authorize(false);
		if (mode === "denied" || mode === "cancel") {
			assert.equal(ok, false);
			await assert.rejects(readFile(pin), { code: "ENOENT" });
			assert.equal(await events(), mode === "cancel" ? "P" : "PT");
			return;
		}
		assert.ok(ok);
		await mic.action("start");
		await Promise.race([
			new Promise<void>((resolve) => {
				if (ctrl.signal.aborted) resolve();
				else ctrl.signal.addEventListener("abort", () => resolve(), { once: true });
			}),
			delay(2200),
		]);
		assert.equal(ctrl.signal.aborted, true);
		assert.equal(await mic.action("read"), null);
	});
}
it("keeps live samples local, pauses before final and checks pairing on restart", async (t) => {
	const { home, events, pin } = await mac(t);
	const ctrl = new AbortController();
	t.after(() => ctrl.abort());
	const endpoint = device(home, identity)!;
	assert.match(endpoint.code, /^\d{6}$/);
	const result = { state: "final", language: "it", text: "Sì" } as const;
	const mic = capture(endpoint, { feed: async () => result }, ctrl.signal, () => ctrl.abort());
	assert.ok(await mic.authorize(false));
	assert.equal(await events(), "PT");
	assert.deepEqual(await mic.action("start"), { state: "started" });
	const out = await mic.action("read");
	assert.ok(out?.state === "frame");
	assert.deepEqual(out.result, result);
	assert.ok(!("pcm" in out));
	assert.equal(await events(), "PTSM");
	assert.equal(device(home, identity)?.code, "");
	for (const k of Object.keys(identity)) assert.throws(() => device(home, { ...identity, [k]: "other" }));
	assert.throws(() => device(home, { ...identity, signIn: undefined }));
	await rm(pin);
	assert.equal(await mic.action("start"), null);
	assert.equal(await events(), "PTSM");
});

it("caps a recording at exactly 28 seconds even across a partial last frame and stop tail", async (t) => {
	const { home, events } = await mac(t, "limit");
	const ctrl = new AbortController();
	t.after(() => ctrl.abort());
	const mic = capture(device(home, identity)!, { feed: async () => null }, ctrl.signal, () => ctrl.abort());
	assert.ok(await mic.authorize(true));
	assert.equal((await mic.action("start"))?.state, "started");
	let out = await mic.action("read");
	while (out?.state === "frame") out = await mic.action("read");
	assert.equal(out?.state === "clip" && out.pcm.length, 896000);
	assert.equal(await events(), "PTSM");
	assert.equal(await mic.action("start"), null);
});

const macOnly = { skip: process.platform !== "darwin" };
it("ties the native input to one owner sign-in and the initiating page", macOnly, async (t) => {
	const { events } = await mac(t);
	const server = await testServer({ plugins: ["./freehands"] }, ctx);
	try {
		const by = await owner(server, ctx);
		const store = await thingsStore(server.host, ctx);
		const session = sessionOf(
			await store.makeWorkspace(
				{
					workspace: store.pi,
					kind: SessionWorkspace.name,
					name: "Capture",
					input: { shared: true },
					by: { kind: "person", person: by.person },
				},
				ctx,
			),
		);
		const params = { session, conversation: ROOT_CONVERSATION };
		const first = await server.client(by, ctx),
			second = await server.client(by, ctx);
		await second.root(async (d) => {
			const other = await d.get(Calls, params);
			await first.root(async (c) => {
				const calls = await c.get(Calls, params);
				const id = uuidv7();
				const start = await calls.listen({ id, mac: true }, c);
				assert.ok(typeof start === "object" && start.pair.length === 6);
				assert.equal(await other.authorize({ id, record: true }, d), false);
				await assert.rejects(events(), { code: "ENOENT" });
				assert.ok(await calls.authorize({ id, record: true }, c));
				assert.equal(await events(), "PT");
				assert.equal(await other.capture({ id, action: "start" }, d), null);
				assert.deepEqual(await calls.capture({ id, action: "start" }, c), { state: "started" });
				assert.equal(await other.capture({ id, action: "read" }, d), null);
				assert.equal(await calls.feed({ id, pcm: new Uint8Array(640) }, c), null);
				assert.equal((await calls.capture({ id, action: "read" }, c))?.state, "frame");
				const out = await calls.capture({ id, action: "finish" }, c);
				assert.ok(out?.state === "clip" && out.pcm.length >= 640);
				assert.equal(await events(), "PTSM");
				await calls.end({ id }, c);
				assert.equal(await other.listen({ id: uuidv7(), mac: true }, d), "device");
				const next = uuidv7();
				assert.deepEqual(await calls.listen({ id: next, mac: true }, c), { pair: "" });
				assert.ok(await calls.authorize({ id: next, record: false }, c));
				assert.deepEqual(await calls.capture({ id: next, action: "start" }, c), { state: "started" });
				assert.equal(await events(), "PTSMTS");
			}, ctx);
			// A second reference must not keep the first window's mic alive.
			await delay(100);
			const id = uuidv7();
			assert.equal(await other.listen({ id }, d), "rust");
			await other.end({ id }, d);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.stop(ctx);
	}
});

it("native composer gestures pair once for Live and Record without getUserMedia", macOnly, async (t) => {
	const { events, pin } = await mac(t);
	const page = await openPage(
		{
			plugins: ["./freehands"],
			as: owner,
			viewport: DESKTOP,
			leaveOut: ["onboarding"],
			ownServer: "Private macOS microphone fixture",
		},
		ctx,
	);
	try {
		const b = page.browser;
		const store = await thingsStore(page.server.host, ctx);
		const workspace = await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Talk",
				input: { shared: true },
				by: { kind: "person", person: page.as.person },
			},
			ctx,
		);
		// Model only the Mac host hint; all permission/device I/O is fake.
		await b.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `
			window.webkit={messageHandlers:{piHost:{postMessage(){}}}};
			window.webRequests=0;
			Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia(){webRequests++;throw Error("unexpected WebKit mic")}}});
		`,
		});
		await page.open("/?app=pi.coding.app");
		await b.click(`[data-coding-row="${workspace}"]`);
		const live = "[data-freehands-voice]:enabled",
			record = "[data-freehands-record]:enabled";
		await b.settled(live);
		await b.evaluate(`document.querySelector('${live}').click()`);
		assert.ok(await b.evaluate("!!document.querySelector('[data-freehands-voice]')"));
		await assert.rejects(events(), { code: "ENOENT" });
		async function phase(name: string) {
			// A muted-output advisory is nonfatal. Only an ended call with an
			// alert can short-circuit the wait for the requested phase.
			await b.wait(
				`!!document.querySelector('[data-phase="${name}"]') ||
				(!document.querySelector('[data-phase]') &&
					!!document.querySelector('[data-freehands-problem][data-open] [role=alert]'))`,
			);
			assert.equal(
				await b.evaluate("document.querySelector('[data-phase]')?.dataset.phase"),
				name,
				await b.text("[role=alert]"),
			);
		}
		await b.click(live);
		// The synthetic stream advances from listening to hearing on its second frame.
		// Wait for that stable state, not the brief gap between frames.
		await phase("hearing");
		await b.click("[data-freehands-mute]");
		await phase("muted");
		assert.equal(await events(), "PTSM");
		await b.evaluate("document.querySelector('[data-freehands-resume]').click()");
		assert.equal(await b.evaluate("document.querySelector('[data-phase]').dataset.phase"), "muted");
		await b.click("[data-freehands-resume]");
		await phase("hearing");
		await b.click("[data-freehands-hangup]");
		await b.settled(record);
		await b.click(record);
		await phase("recording");
		await b.click("[data-freehands-stop]");
		await phase("review");
		assert.equal(await events(), "PTSMSTSM");
		assert.equal(await b.evaluate("webRequests"), 0);
		const attachment = "[data-composer-field] [data-freehands-attachment]";
		await b.settled(attachment);
		assert.match(await b.text(attachment), /Voice\.wav · 0:\d\d/);
		await b.click(`${attachment} [data-freehands-open]`);
		await b.settled("[data-freehands-transcript]");
		assert.equal(await b.evaluate("document.querySelector('[data-freehands-transcript]').value"), "Hello!");
		await b.evaluate("window.dispatchEvent(new Event('blur'))");
		await phase("review");
		await b.escape();
		await b.wait("!document.querySelector('[data-freehands-review]')");
		const field = "[contenteditable=true][role=textbox]";
		await b.type(field, "Keep typing");
		// A real Pi file chip in the same disposable composer must survive.
		await b.evaluate(`(()=>{
			const data=new DataTransfer();
			data.items.add(new File(["draft"],"keep.txt",{type:"text/plain"}));
			document.querySelector('${field}').dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
		})()`);
		await b.wait("!!document.querySelector('[data-file-chip=name]')");
		const draft = await b.text(field);
		assert.match(draft, /Keep typing/);
		await b.click(`${attachment} [data-freehands-hangup]`);
		assert.equal(await b.text(field), draft);
		assert.equal(await b.text("[data-file-chip=name]"), "keep.txt");
		await b.settled(live);
		await b.click(live);
		await phase("hearing");
		await b.evaluate("window.dispatchEvent(new Event('blur'))");
		await b.settled(live);
		assert.equal(await events(), "PTSMSTSMTS");
		await b.escape();
		// A mismatched pairing must never retry with the browser microphone.
		await writeFile(pin, "0".repeat(64));
		await b.click(record);
		await b.wait("!!document.querySelector('[data-freehands-problem][data-open] [role=alert]')");
		assert.equal(await events(), "PTSMSTSMTS");
		assert.equal(await b.evaluate("webRequests"), 0);
		assert.deepEqual(page.server.errors, []);
		assert.deepEqual(page.server.pageErrors, []);
	} finally {
		await page.close(ctx);
	}
});
