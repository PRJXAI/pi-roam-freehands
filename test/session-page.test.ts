import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { AssistantEntry, BACKGROUND_CONTEXT as ctx, sessionOf } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { placed } from "./placed.ts";

// The native Pi path is real. Only the local decoder, mic and speech output are
// fixtures. Never use a user's account, their installed model or their devices.
it(
	"Live sends on pause, typing cancels; Record waits for explicit Send and preserves drafts on retry",
	{
		skip: process.platform !== "darwin" || process.arch !== "arm64",
	},
	async (t) => {
		const old = process.env.HOME;
		const root = await mkdtemp(join(tmpdir(), "freehands-fixture-"));
		process.env.HOME = root;
		t.after(async () => {
			if (old) process.env.HOME = old;
			else delete process.env.HOME;
			await rm(root, { recursive: true, force: true });
		});
		const bin = join(root, ".local/share/pi-roam-freehands/whisper-v1/bin");
		const model = join(
			root,
			".cache/huggingface/hub/models--mlx-community--whisper-large-v3-turbo/snapshots/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb",
		);
		await mkdir(bin, { recursive: true });
		await mkdir(model, { recursive: true });
		for (const f of ["weights.safetensors", "config.json"]) await writeFile(join(model, f), "fixture");
		const decoder = join(root, "decode.mjs");
		await writeFile(
			join(bin, "python"),
			`#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${decoder.replaceAll("'", "'\\''")}'\n`,
			{ mode: 0o700 },
		);
		await writeFile(
			decoder,
			`
 console.log("ready");
 let bytes=Buffer.alloc(0),n=0;
 for await(const chunk of process.stdin){
   bytes=Buffer.concat([bytes,chunk]);
   if(bytes.length<4||bytes.length<bytes.readUInt32LE()+4)continue;
   if(bytes.length<48000)process.exit(1);
   bytes=Buffer.alloc(0);
   if(++n===1)console.log("en Can you hear me?");
   else {await new Promise(r=>setTimeout(r,1400));console.log("it Non inviare");}
 }`,
		);
		const page = await openPage(
			{ plugins: ["./freehands", TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, leaveOut: ["onboarding"] },
			ctx,
		);
		try {
			const b = page.browser;
			const store = await thingsStore(page.server.host, ctx);
			const provider = await testModelProvider(
				page.server,
				{ workspace: store.pi, by: page.as, script: ["I hear you.", "Note received."] },
				ctx,
			);
			const session = await store.makeWorkspace(
				{
					workspace: store.pi,
					kind: SessionWorkspace.name,
					name: "Talk",
					input: { shared: true, model: { provider, model: ids.model("faux-1"), thinking: "off" } },
					by: { kind: "person", person: page.as.person },
				},
				ctx,
			);
			await b.colorScheme("dark");
			await page.open("/?app=pi.coding.app");
			await b.click(`[data-coding-row="${session}"]`);
			const start = "[data-freehands-voice]:enabled";
			const field = '[contenteditable="true"][role="textbox"]';
			// A press at a point, where `click` has no count to give or no selector to aim at.
			async function press(x: number, y: number, clickCount = 1) {
				for (const type of ["mousePressed", "mouseReleased"])
					await b.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount });
			}
			await b.settled(start);
			await b.type(field, "Keep this");
			await b.evaluate(`(()=>{
  window.tracks=[];window.heard=[];
  Object.defineProperty(navigator,"mediaDevices",{value:{async getUserMedia(){
   const audio=window.syn=new AudioContext();
   await audio.resume();const dest=window.out=audio.createMediaStreamDestination();
   tracks.push(dest.stream.getAudioTracks()[0]);return dest.stream;
  }}});
  speechSynthesis.getVoices=()=>[{lang:"en-US",localService:true}];
  window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}};
  speechSynthesis.speak=piece=>{heard.push(piece)};
  window.talk=()=>{const src=syn.createOscillator();src.connect(out);src.start(syn.currentTime+0.2);src.stop(syn.currentTime+0.7)};
 })()`);
			assert.equal(await b.evaluate("tracks.length"), 0);
			await b.click(start);
			await b.wait("!!document.querySelector('[data-phase=listening]')");
			assert.ok(!(await b.evaluate("!!document.querySelector('[data-freehands-panel],[data-freehands-settings]')")));
			await placed(b, "wide-listening");
			await b.settled("[data-freehands-mute]");
			await b.click("[data-freehands-mute]");
			await b.wait("!tracks[0].enabled");
			await b.settled("[data-freehands-resume]");
			await placed(b, "wide-muted");
			await b.click("[data-freehands-resume]");
			await b.wait("tracks[0].enabled");
			await b.evaluate("talk()");
			await b.wait("heard.length===1 || !!document.querySelector('[data-freehands-mode=text]')");
			assert.equal(await b.evaluate("heard.length"), 1, await b.text("[data-freehands-mode]"));
			assert.equal(await b.evaluate("heard[0].text"), "I hear you.");
			await b.settled("[data-freehands-skip]");
			await placed(b, "wide-speaking");
			assert.equal(await b.evaluate("tracks[0].enabled"), false);
			assert.equal((await b.text(field)).trim(), "Keep this");
			await b.evaluate("heard[0].onend()");
			await b.wait("tracks[0].enabled");
			const replay = "[data-freehands-replay]";
			await b.settled(replay);
			await placed(b, "wide-replay");
			await b.evaluate(`document.querySelector('${replay}').focus()`);
			await b.enter();
			await b.wait("heard.length===2 && !tracks[0].enabled");
			const exitFocused = "document.activeElement.matches('[data-freehands-hangup]')";
			assert.ok(await b.evaluate(exitFocused));
			assert.equal(await b.evaluate("heard[1].text"), "I hear you.");
			await b.evaluate("heard[1].onerror()");
			await b.wait("!!document.querySelector('[data-phase=playback]')");
			await b.settled(replay);
			await placed(b, "wide-playback-error");
			assert.equal(await b.evaluate("tracks[0].enabled"), false);
			await b.wait("!!document.querySelector('[data-freehands-problem][data-open]')");
			await b.escape();
			await b.wait("!document.querySelector('[data-freehands-problem]')");
			assert.ok(await b.evaluate("tracks[0].readyState==='live' && !tracks[0].enabled"));
			await b.evaluate("document.querySelector('[data-freehands-skip]').focus()");
			await b.enter();
			await b.wait("tracks[0].enabled");
			assert.ok(await b.evaluate(exitFocused));
			await b.evaluate("talk()");
			await b.wait("!!document.querySelector('[data-phase=transcribing]')");
			await b.click(field);
			await b.type(field, " typed");
			await b.wait("tracks[0].readyState==='ended' && !!document.querySelector('[data-freehands-mode=text]')");
			assert.match(await b.text(field), /typed/);
			// A double click starts once: its second click lands on Back to text, which took Live's place.
			await b.settled(start);
			const live = await b.box(start);
			for (const count of [1, 2]) await press(live.x + live.width / 2, live.y + live.height / 2, count);
			await b.wait("tracks.length===2 && tracks[1].enabled");
			// A warning closes first. Escape again only if Live stayed on.
			await b.escape();
			if (await b.evaluate("tracks[1].readyState==='live'")) await b.escape();
			await b.wait("tracks[1].readyState==='ended'");
			assert.ok(await b.evaluate(`document.activeElement===document.querySelector('${field}')`));
			const draft = await b.text(field);
			const record = "[data-freehands-record]:enabled";
			const note = "[data-freehands-transcript]";
			const send = "[data-freehands-send]:enabled";
			const open = "[data-composer-field] [data-freehands-attachment] [data-freehands-open]";
			const remove = "[data-composer-field] [data-freehands-attachment] [data-freehands-hangup]";
			await b.evaluate(`(()=>{
				window.attempts=0;
				const original=XMLHttpRequest.prototype.send;
				XMLHttpRequest.prototype.send=function(data){
					if(data?.name==="Voice.wav" && window.holdUpload){
						window.uploadStarted=true;
						this.abort=()=>{window.uploadAborted=true;this.onabort(new Event("abort"))};
						return;
					}
					if(data?.name==="Voice.wav" && ++attempts===1) {
						queueMicrotask(()=>this.onerror(new Event("error")));
						return;
					}
					return original.apply(this,arguments);
				};
			})()`);
			// A full pause is still part of the recording. Stop leaves a local
			// attachment inside Pi's field without opening a popup or uploading.
			async function recordNote(index: number, width = "wide") {
				await b.settled(record);
				await b.click(record);
				await b.wait("!!document.querySelector('[data-phase=recording]')");
				await placed(b, `${width}-recording`);
				await b.evaluate("talk()");
				await b.wait(`syn.currentTime>2.65 && !!document.querySelector('[data-phase=recording]')`);
				await b.click("[data-freehands-stop]");
				await b.wait(`tracks[${index}].readyState==='ended'`);
				await b.settled(open);
				assert.ok(await b.evaluate("!document.querySelector('[data-freehands-review]')"));
				assert.equal(await b.evaluate("attempts"), 0);
				assert.equal(await b.text(field), draft);
				await placed(b, `${width}-attachment`);
			}
			async function review(width = "wide") {
				await b.click(open);
				await b.settled(send);
				assert.equal(await b.evaluate(`document.querySelector('${note}').value`), "Can you hear me?");
				assert.equal(await b.evaluate("attempts"), 0);
				await placed(b, `${width}-review`);
			}
			await recordNote(2);
			await b.click(remove);
			assert.equal(await b.evaluate("attempts"), 0);
			await b.settled(record);
			assert.ok(await b.evaluate(`document.activeElement===document.querySelector('${field}')`));
			await recordNote(3);
			await review();
			// A press outside closes the preview, not the attachment.
			const box = await b.box(field);
			await press(box.x, box.y / 2);
			await b.wait("!document.querySelector('[data-freehands-review]')");
			await review();
			await b.evaluate("window.holdUpload=true");
			await b.evaluate(`(()=>{const send=document.querySelector('${send}');send.click();send.click()})()`);
			await b.wait("window.uploadStarted===true");
			// Pending Elanor buttons remain focusable and use aria-disabled rather than :disabled.
			assert.ok(
				await b.evaluate(
					`document.querySelector('${note}').readOnly && !!document.querySelector('[data-freehands-send][aria-busy=true][aria-disabled=true]')`,
				),
			);
			await b.click("[data-freehands-hangup]");
			await b.wait("window.uploadAborted===true && !document.querySelector('[data-freehands-review]')");
			await b.evaluate("window.holdUpload=false");
			await b.size(PHONE);
			// Resizing Chromium returns before Pi replaces the sidebar with its phone drawer.
			await b.settled("[data-coding-rail-open]");
			await b.colorScheme("light");
			await recordNote(4, "narrow");
			await review("narrow");
			// A drawer's Back closes popups. The attachment survives.
			await b.click("[data-coding-rail-open]");
			await b.settled("[data-coding-rail] [data-coding-new]");
			await b.back();
			// The drawer can still cover Attach on the left as it slides away.
			await b.settled("[data-composer-attach]");
			await b.wait("!document.querySelector('[data-freehands-review]')");
			await review("narrow");
			assert.ok(await b.evaluate("!!document.querySelector('[data-freehands-review][data-open]')"));
			await b.evaluate(`document.querySelector('${note}').select()`);
			await b.call("Input.insertText", { text: "/not-a-command" });
			await b.wait("!!document.querySelector('[data-freehands-send]:disabled')");
			await b.evaluate(`document.querySelector('${note}').select()`);
			await b.call("Input.insertText", { text: "Edited note" });
			// The edit and its focus survive a change of theme under the review.
			await b.colorScheme("dark");
			assert.ok(await b.evaluate(`document.activeElement===document.querySelector('${note}')`));
			await b.escape();
			await b.wait("!document.querySelector('[data-freehands-review]')");
			await b.click(open);
			await b.settled(send);
			assert.equal(await b.evaluate(`document.querySelector('${note}').value`), "Edited note");
			// Reopening the edited attachment changes the popup's height. Wait for
			// ResizeObserver to reposition it before computing click coordinates.
			await b.wait(`!!document.querySelector('${send}')`);
			await b.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
			await b.settled("[data-freehands-review]");
			await b.settled(send);
			await b.click(send);
			await b.wait("document.body.innerText.includes('Upload failed')");
			assert.equal(await b.evaluate(`document.querySelector('${note}').value`), "Edited note");
			assert.equal(await b.evaluate("attempts"), 1);
			await b.evaluate(`(()=>{const send=document.querySelector('${send}');send.click();send.click()})()`);
			await b.wait("document.body.innerText.includes('Note received.')");
			assert.equal(await b.evaluate("attempts"), 2);
			assert.equal(await b.evaluate("heard.length"), 2);
			assert.equal(await b.evaluate("tracks.length"), 5);
			assert.equal(await b.text(field), draft);
			const client = await page.server.client(page.as, ctx);
			await client.root(async (c) => {
				const feed = await c.get(AgentConversation, {
					session: sessionOf(session),
					conversation: ROOT_CONVERSATION,
				});
				assert.ok(feed.view);
				const { entries } = feed.view.value as { entries: { kind: string }[] };
				const inputs = entries.filter((e) => e.kind === INPUT_ENTRY);
				assert.equal(inputs.length, 2);
				assert.match(JSON.stringify(inputs[1]), /Edited note/);
				assert.match(JSON.stringify(inputs[1]), /Voice\.wav/);
				assert.match(JSON.stringify(inputs[1]), /pi\.files\.file/);
				assert.match(JSON.stringify(inputs), /Can you hear me/);
				assert.doesNotMatch(JSON.stringify(inputs), /Keep this|Non inviare/);
				assert.equal(entries.filter((e) => e.kind === AssistantEntry.kind).length, 2);
				assert.ok(!entries.some((e) => e.kind === ChatEntry.kind));
			}, ctx);
			assert.deepEqual(page.server.errors, []);
			assert.deepEqual(page.server.pageErrors, []);
		} finally {
			await page.close(ctx);
		}
	},
);
