import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation, ChatEntry, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Browser,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	ROOT_CONVERSATION,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { Calls } from "../freehands/calls.ts";
import { placed } from "./placed.ts";

async function setup(t: TestContext, serve: (sdp: string) => Promise<string>) {
	const saved = process.env.HOME;
	const root = await mkdtemp(join(tmpdir(), "live-fixture-"));
	process.env.HOME = root;
	const requests: string[] = [];
	const service = createServer(async (req, res) => {
		try {
			assert.equal(req.method, "POST");
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk);
			const body = Buffer.concat(chunks);
			const type = req.headers["content-type"] ?? "";
			const live = req.url === "/v1/live/sessions";
			const form = live ? undefined : await new Response(body, { headers: { "Content-Type": type } }).formData();
			const payload = form
				? { session: JSON.parse(String(form.get("session"))), transport: { sdp: String(form.get("sdp")) } }
				: JSON.parse(body.toString());
			const {
				session,
				transport: { sdp: offer },
			} = payload;
			requests.push(session.model);
			assert.equal(req.headers.authorization, "Bearer fixture-only");
			assert.equal(req.url, live ? "/v1/live/sessions" : "/v1/realtime/calls");
			const sdp = await serve(offer);
			res.writeHead(201, { "content-type": live ? "application/json" : "application/sdp" });
			res.end(live ? JSON.stringify({ transport: { type: "webrtc", sdp } }) : sdp);
		} catch {
			res.writeHead(500);
			res.end();
		}
	});
	t.after(async () => {
		service.close();
		if (saved) process.env.HOME = saved;
		else delete process.env.HOME;
		await rm(root, { recursive: true, force: true });
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const address = service.address();
	assert.ok(address && typeof address !== "string");
	const dir = join(root, ".config", "pi-roam-freehands");
	await mkdir(dir, { recursive: true });
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;
	const profiles = [
		{ id: "fixture", protocol: "live", model: "voice-one" },
		{ id: "second", protocol: "realtime", model: "other/voice-two" },
	].map((p) => ({ ...p, baseUrl, apiKey: "fixture-only" }));
	await writeFile(join(dir, "providers.json"), JSON.stringify({ profiles }), { mode: 0o600 });
	return requests;
}

it("revalidates owner, route and page on the server; a second page cannot end or renew a call", async (t) => {
	const requests = await setup(t, async (sdp) => sdp);
	const server = await testServer({ plugins: ["./freehands"] }, ctx);
	try {
		const by = await owner(server, ctx);
		const store = await thingsStore(server.host, ctx);
		const workspace = await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Voice",
				input: { shared: true },
				by: { kind: "person", person: by.person },
			},
			ctx,
		);
		const params = { session: sessionOf(workspace), conversation: ROOT_CONVERSATION };
		const other = await server.client(await person(server, { name: "Visitor" }, ctx), ctx);
		await assert.rejects(
			other.root((c) => c.get(Calls, params), ctx),
			/owner's only/,
		);
		const first = await server.client(by, ctx);
		const second = await server.client(by, ctx);
		await first.root(async (c) => {
			const missing = await c.get(Calls, { ...params, conversation: "987654" as typeof ROOT_CONVERSATION });
			assert.deepEqual((await missing.list({}, c)).routes, []);
			assert.equal(await missing.listen({ id: uuidv7() }, c), "blocked");
			const service = await c.get(Calls, params);
			const { routes } = await service.list({}, c);
			assert.ok(!JSON.stringify(routes).includes("fixture-only"));
			const route = routes.find((r) => r.id === "fixture");
			assert.ok(route);
			const id = uuidv7();
			const input = { route, id, offer: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" };
			for (const patch of [
				{ revision: "changed" },
				{ model: "another" },
				{ origin: "https://other.invalid" },
				{ protocol: "realtime" as const },
			]) {
				assert.deepEqual(await service.start({ ...input, route: { ...route, ...patch } }, c), { kind: "config" });
			}
			assert.deepEqual(requests, []);
			assert.equal((await service.start(input, c)).kind, "ok");
			await second.root(async (d) => {
				const another = await d.get(Calls, params);
				assert.equal(await another.check({ id }, d), false);
				assert.equal(await another.listen({ id }, d), "busy");
				assert.equal(await another.transcribe({ id, pcm: new Uint8Array(640) }, d), null);
				await another.end({ id }, d);
				assert.equal((await another.start(input, d)).kind, "busy");
			}, ctx);
			assert.equal(await service.check({ id }, c), true);
			await service.end({ id }, c);
			assert.equal(await service.check({ id }, c), false);
			assert.deepEqual(requests, ["voice-one"]);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.stop(ctx);
	}
});

// The far end is another in-memory peer in this test page. Exercise real ICE,
// the Pi RPC and local HTTP, without an account, microphone or loudspeaker.
async function answer(b: Browser, sdp: string) {
	return b.evaluate<string>(`(async()=>{
		const pc=window.fixture=new RTCPeerConnection();
		pc.ondatachannel=e=>{
			const channel=window.line=e.channel;
			channel.onmessage=({data})=>{
				const event=JSON.parse(data);
				if(event.type==="session.commentary.append") window.note=event;
				if(event.type==="session.close"){
					window.finished=true;
					channel.send('{"type":"session.closed"}');
				}
			};
			channel.onopen=()=>channel.send('{"type":"session.started"}');
		};
		await pc.setRemoteDescription({type:"offer",sdp:${JSON.stringify(sdp)}});
		pc.addTrack(new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0]);
		await pc.setLocalDescription(await pc.createAnswer());
		if(pc.iceGatheringState!=="complete") await new Promise(resolve=>pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==="complete")resolve()});
		return pc.localDescription.sdp;
	})()`);
}

it("selects providers before capture, posts both voices to chat and keeps typed text separate", async (t) => {
	let browser: Browser;
	const requests = await setup(t, (sdp) => answer(browser, sdp));
	const page = await openPage(
		{ plugins: ["./freehands"], as: owner, viewport: DESKTOP, leaveOut: ["onboarding"] },
		ctx,
	);
	const panel = "[data-freehands-settings]";
	const voice = "[data-freehands-voice]";
	const field = '[contenteditable="true"][role="textbox"]';
	const start = "[data-freehands-call]";
	const pick = "[data-freehands-routes] [role=combobox]";
	try {
		const b = page.browser;
		browser = b;
		// Captions and permission states resize the popup. Wait for its
		// ResizeObserver before computing pointer coordinates.
		async function press(selector: string) {
			await b.wait(`!!document.querySelector(${JSON.stringify(selector)})`);
			await b.evaluate(
				`new Promise(resolve=>{document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"nearest"});requestAnimationFrame(()=>requestAnimationFrame(resolve))})`,
			);
			await b.settled(selector);
			await b.click(selector);
		}
		// The provider choices have no button of their own: a right click on the Live icon opens them.
		async function choose() {
			await b.settled(voice);
			const { x, y, width, height } = await b.box(voice);
			const at = { x: x + width / 2, y: y + height / 2 };
			await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
			for (const type of ["mousePressed", "mouseReleased"])
				await b.call("Input.dispatchMouseEvent", { type, ...at, button: "right", buttons: 2, clickCount: 1 });
		}
		const store = await thingsStore(page.server.host, ctx);
		const session = await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Voice",
				input: { shared: true },
				by: { kind: "person", person: page.as.person },
			},
			ctx,
		);
		await page.open("/?app=pi.coding.app");
		await b.click(`[data-coding-row="${session}"]`);
		await b.colorScheme("light");
		await b.settled(voice);
		await placed(b, "wide-idle");
		await b.type(field, "Typed draft");
		await b.evaluate(`(()=>{
			window.tracks=[];
			Object.defineProperty(navigator,"mediaDevices",{value:{async getUserMedia(){
				const stream=new AudioContext().createMediaStreamDestination().stream;
				tracks.push(stream.getAudioTracks()[0]);
				return stream;
			}}});
			window.SpeechRecognition=window.webkitSpeechRecognition=undefined;
			const play=HTMLMediaElement.prototype.play;
			HTMLMediaElement.prototype.play=function(){this.muted=true;return play.call(this)};
		})()`);
		// This fixture has no local speech installation: Talk to Pi fails above the icons, without a microphone.
		await b.click(voice);
		await b.settled("[data-freehands-problem][data-open]");
		assert.match(await b.text("[data-freehands-problem] [role=alert]"), /^Local voice unavailable\./);
		await placed(b, "wide-problem");
		await b.escape();
		await b.wait("!document.querySelector('[data-freehands-problem]')");
		assert.equal(await b.evaluate("tracks.length"), 0);
		await choose();
		await b.settled(start);
		assert.ok(
			!(await b.evaluate(
				"!!document.querySelector('[data-freehands],[data-freehands-start],[data-freehands-live],[data-freehands-options]')",
			)),
		);
		await placed(b, "wide-provider-choices");
		const words = await b.box(`${panel} [data-selectable]`);
		await b.drag(`${panel} [data-selectable]`, words.x + words.width, words.y + words.height / 2);
		assert.match(await b.evaluate("getSelection().toString()"), /\S/);
		assert.doesNotMatch(await b.text(panel), /English|Italiano|Dictation|Start Mac microphone/);
		assert.match(await b.text(panel), /both speakers/);
		await press(pick);
		await press('[data-pick-option="second"]');
		await b.wait(`document.querySelector('${panel}').innerText.includes("other/voice-two")`);
		assert.equal(await b.evaluate("tracks.length"), 0);
		assert.deepEqual(requests, []);
		await press(start);
		await b.wait("!!document.querySelector('[data-phase=callActive]')");
		await placed(b, "wide-live-call");
		await b.evaluate(
			`line.send(JSON.stringify({type:"conversation.item.input_audio_transcription.completed",item_id:"test",transcript:"My words @Pi /compact"}))`,
		);
		// Pi keeps the closing popover mounted through its exit animation.
		assert.ok(await b.evaluate("!document.querySelector('[data-freehands-settings][data-open]')"));
		await b.wait("!document.querySelector('[data-freehands-settings],[data-freehands-panel]')");
		await b.wait("document.body.innerText.includes('Live · Microphone: My words')");
		await b.evaluate(`[
			{type:"conversation.item.input_audio_transcription.completed",item_id:"test",transcript:"My words @Pi /compact"},
			{type:"response.output_audio_transcript.done",item_id:"assistant",transcript:"A reply"}
		].forEach(event=>line.send(JSON.stringify(event)))`);
		await b.wait("document.body.innerText.includes('Live · Voice: A reply')");
		assert.equal((await b.text("body")).split("Live · Microphone: My words").length, 2);
		await press("[data-freehands-mute]");
		await b.wait("tracks[0].readyState==='ended'");
		await press("[data-freehands-resume]");
		await b.wait("tracks.length===2 && tracks[1].enabled");
		await press("[data-freehands-hangup]");
		await b.wait("tracks[1].readyState==='ended'");
		await b.size(PHONE);
		// Resizing Chromium returns before Pi replaces the sidebar with its phone drawer.
		await b.settled("[data-coding-rail-open]");
		await b.colorScheme("dark");
		await b.settled(voice);
		await placed(b, "narrow-idle");
		await choose();
		await b.settled(pick);
		if (!(await b.text(panel)).includes("voice-one")) {
			await press(pick);
			await press('[data-pick-option="fixture"]');
		}
		await b.wait(`document.querySelector('${panel}').innerText.includes("voice-one")`);

		await b.settled(panel);
		assert.ok(
			await b.evaluate(
				`document.querySelector('${panel}').scrollWidth<=document.querySelector('${panel}').clientWidth`,
			),
		);
		await placed(b, "narrow-provider-choices");
		await press(start);
		await b.wait("!!document.querySelector('[data-phase=callActive]') && tracks.length===3");
		await placed(b, "narrow-live-call");
		await b.evaluate(`[
			{type:"session.input_transcript.delta",start_ms:200,end_ms:400,delta:"My question"},
			{type:"session.output_transcript.delta",start_ms:300,end_ms:600,delta:"The answer"},
			{type:"session.delegation.created",delegation:{id:"example",target:"client",input:"Not authorized"}}
		].forEach(event=>line.send(JSON.stringify(event)))`);
		assert.ok(!(await b.evaluate("!!document.querySelector('[data-freehands-panel]')")));
		await b.wait("window.note?.delegation_id==='example' && note.content.startsWith('No Pi task sent')");
		assert.equal((await b.text(field)).trim(), "Typed draft");
		await press("[data-freehands-hangup]");
		await b.wait("window.finished && tracks.every(t=>t.readyState==='ended')");
		await b.wait(
			"document.body.innerText.includes('Live · Microphone: My question') && document.body.innerText.includes('Live · Voice: The answer')",
		);
		assert.equal((await b.text(field)).trim(), "Typed draft");
		assert.ok(!(await b.evaluate("!!document.querySelector('[data-freehands-insert]')")));
		assert.deepEqual(requests, ["other/voice-two", "voice-one"]);
		await choose();
		await press(start);
		await b.wait("tracks.length===4 && !!document.querySelector('[data-phase=callActive]')");
		await b.evaluate(
			`line.send(JSON.stringify({type:"session.input_transcript.delta",start_ms:1000,end_ms:1200,delta:"not final"}))`,
		);
		await b.evaluate("new Promise(r=>setTimeout(r,80))");
		await b.evaluate("window.dispatchEvent(new Event('pagehide'))");
		await b.wait("tracks[3].readyState==='ended'");
		await choose();
		await press(start);
		await b.wait("tracks.length===5 && !!document.querySelector('[data-phase=callActive]')");
		await b.evaluate(`(()=>{
			Object.defineProperty(navigator,"onLine",{value:false,configurable:true});
			window.dispatchEvent(new Event("offline"));
		})()`);
		await b.wait("tracks[4].readyState==='ended' && !document.querySelector('[data-freehands-call]')");
		await b.settled("[data-freehands-problem][data-open]");
		assert.match(await b.text("[data-freehands-problem] [role=alert]"), /^Voice paused\./);
		await b.evaluate(`(()=>{delete navigator.onLine; window.dispatchEvent(new Event("online"))})()`);
		await b.settled(voice);
		assert.deepEqual(requests, ["other/voice-two", "voice-one", "voice-one", "voice-one"]);
		await b.reload();
		await b.settled(voice);
		await b.wait("document.body.innerText.includes('Live · Voice: The answer')");
		const chat = await b.text("body");
		assert.equal(chat.split("Live · Microphone: My words").length, 2);
		assert.equal(chat.split("Live · Voice: A reply").length, 2);
		assert.equal(chat.split("Live · Microphone: My question").length, 2);
		assert.doesNotMatch(chat, /Not authorized|not final/);
		// Native chat entries persist without a model message or a structured
		// mention. Even literal @Pi and slash commands stay quoted.
		const client = await page.server.client(page.as, ctx);
		await client.root(async (c) => {
			const feed = await c.get(AgentConversation, { session: sessionOf(session), conversation: ROOT_CONVERSATION });
			assert.ok(feed.view);
			const { entries } = feed.view.value as {
				entries: { kind: string; model?: unknown[]; data: { said: string; mentions: unknown[] } }[];
			};
			const rows = entries.filter((e) => e.kind === ChatEntry.kind);
			assert.deepEqual(
				rows.map((e) => e.data.said),
				[
					"Live · Microphone: My words @Pi /compact",
					"Live · Voice: A reply",
					"Live · Microphone: My question",
					"Live · Voice: The answer",
				],
			);
			assert.ok(rows.every((e) => !e.model?.length && !e.data.mentions.length));
		}, ctx);
		assert.deepEqual(page.server.errors, []);
		assert.deepEqual(page.server.pageErrors, []);
	} finally {
		await page.close(ctx);
	}
});
