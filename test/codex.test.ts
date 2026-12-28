import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { captions } from "../freehands/captions.ts";
import { codexOffer } from "../freehands/codex.ts";

// A throwaway stdio app server. Record method names only, never SDP or account
// data. The real CLI and network are not used in the regression suite.
async function bridge(t: TestContext, mode: string) {
	const dir = await mkdtemp(join(tmpdir(), "freehands-cli-"));
	const cli = join(dir, "test-cli");
	const calls = join(dir, "methods");
	const server = join(dir, "test.mjs");
	const ctrl = new AbortController();
	t.after(async () => {
		ctrl.abort();
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(
		cli,
		`#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${server.replaceAll("'", "'\\''")}'\n`,
		{ mode: 0o700 },
	);
	await writeFile(
		server,
		`
	import {appendFileSync} from "node:fs";
	import {createInterface} from "node:readline";
	const mode=${JSON.stringify(mode)};
	const threadId="fixture";
	const send=x=>console.log(JSON.stringify(x));
	for await(const line of createInterface({input:process.stdin})){
		const {id,method,params,error}=JSON.parse(line);
		appendFileSync(${JSON.stringify(calls)},(method??(error?"refused":"approved"))+"\\n");
		if(method==="initialize")send({id,result:{}});
		if(method==="account/read")send({id,result:{account:{type:mode==="key"?"apiKey":"chatgpt"}}});
		if(method==="thread/start"){
			if(!params.ephemeral || params.environments.length || params.sandbox!=="read-only")process.exit(1);
			send({id,result:{thread:{id:threadId,ephemeral:true},modelProvider:"openai",approvalPolicy:"untrusted",sandbox:{type:"readOnly",networkAccess:mode==="network"}}});
		}
		if(method==="thread/realtime/start"){
			if(!params.prompt.includes("switching when they switch") || params.includeStartupContext || params.transport.type!=="webrtc" || params.version!=="v3")process.exit(1);
			if(mode==="approval"){send({method:"item/commandExecution/requestApproval",id:12});continue}
			send({method:"thread/realtime/sdp",params:{threadId:"other",sdp:"v=0 wrong"}});
			send({id,result:{}});
			send({method:"thread/realtime/started",params:{threadId,version:mode==="legacy"?"v2":"v3"}});
			if(mode==="error"){send({method:"thread/realtime/error",params:{threadId,message:"private"}});continue}
			send({method:"thread/realtime/sdp",params:{threadId,sdp:"v=0 fixture"}});
		}
	}
	`,
	);
	const ended = t.mock.fn();
	const answer = codexOffer(cli, "v=0 offer", AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]), ended);
	return { answer, ended, close: () => ctrl.abort(), history: async () => readFile(calls, "utf8") };
}

it("requires a fresh restricted ChatGPT thread, correct session and complete v3 handshake; stops once", async (t) => {
	const call = await bridge(t, "ok");
	assert.equal(await call.answer, "v=0 fixture");
	assert.equal(call.ended.mock.callCount(), 0);
	call.close();
	call.close();
	for (let i = 0; i < 60 && !(await call.history()).includes("realtime/stop"); i++) await delay(10);
	assert.equal(call.ended.mock.callCount(), 1);
	assert.equal(
		await call.history(),
		"initialize\ninitialized\naccount/read\nthread/start\nthread/realtime/start\nthread/realtime/stop\n",
	);
});

for (const mode of ["key", "network", "approval", "legacy", "error"]) {
	it(`rejects Codex ${mode} without exposing diagnostics or changing auth`, async (t) => {
		const call = await bridge(t, mode);
		await assert.rejects(call.answer, { message: "codex" });
		assert.equal(call.ended.mock.callCount(), 1);
		if (mode === "key") assert.doesNotMatch(await call.history(), /thread\/start/);
		if (mode === "network") assert.doesNotMatch(await call.history(), /realtime\/start/);
		if (mode === "approval") {
			for (let i = 0; i < 60 && !(await call.history()).includes("refused"); i++) await delay(10);
			assert.match(await call.history(), /refused/);
		}
	});
}

it("keeps overlapping Codex captions independent, ignoring partials and ignoring requests", () => {
	const posted: string[] = [];
	const { event: receive } = captions(
		"codex",
		() => assert.fail("unexpected delegation"),
		(role, text) => posted.push(`${role}: ${text}`),
		() => assert.fail("unexpected close"),
	);
	receive({ type: "turn.created", turn: { id: "a", role: "assistant", transcript: "Four" } });
	receive({ type: "turn.created", turn: { id: "u", role: "user", transcript: " due" } });
	receive({ type: "turn.delta", turn_id: "u", delta: " piu" });
	receive({ type: "turn.done", turn: { id: "u", role: "user", transcript: "Due più due?" } });
	receive({ type: "delegation.created", item: { text: "ignored" } });
	receive({ type: "turn.delta", turn_id: "unknown", delta: "ignored" });
	receive({ type: "turn.done", turn: { id: "u", role: "user", transcript: "Due più due?" } });
	assert.deepEqual(posted, ["user: Due più due?"]);
	receive({ type: "turn.done", turn: { id: "a", role: "assistant", transcript: "Quattro." } });
	assert.deepEqual(posted, ["user: Due più due?", "assistant: Quattro."]);
});
