import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { SPEECH } from "../freehands/native.ts";
// Exercise the private pipe, failure paths and page leases without using a real
// model, device, account or network service. The fixture records only process IDs.
export async function fixture(t: TestContext, hello = SPEECH) {
	const home = await mkdtemp(join(tmpdir(), "freehands-native-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const root = join(home, ".local/share/pi-roam-freehands", SPEECH);
	const model = join(root, "models/parakeet");
	await mkdir(model, { recursive: true });
	await writeFile(join(model, "parakeet-tdt-0.6b-v3-Q8_0.gguf"), "test");
	const exe = join(root, SPEECH);
	const code = `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' ../fixture.mjs\n`;
	await writeFile(
		join(root, "fixture.mjs"),
		`
import {appendFileSync} from "node:fs";
appendFileSync("../starts",process.pid+"\\n");
const emit=v=>console.log(JSON.stringify(v));
emit({service:"${hello}",version:1,state:"ready"});
let data=Buffer.alloc(0),dirty=false;
for await (const input of process.stdin) {
	data=Buffer.concat([data,input]);
	if(data.length<5 || data.length<5+data.readUInt32LE(1))continue;
	const op=String.fromCharCode(data[0]), first=data[5];
	if(data.length!==5+data.readUInt32LE(1))process.exit(1);
	data=Buffer.alloc(0);
	if(op==="R"){dirty=false;emit({state:"reset"});continue}
	if(first===1) process.exit(1);
	if(first===2) {console.log("x".repeat(33000));continue}
	if(first===6){process.on("SIGTERM",()=>{});setInterval(()=>{},1000);continue}
	if(first===3) {await new Promise(r=>setTimeout(r,2000));emit({state:"final",language:"it",text:"late"});continue}
	if(first===4){emit({state:"final",text:"missing language"});continue}
	if(op==="C" || first===5)emit({state:"final",language:"en",text:"Hello!",cached:true});
	else emit({state:dirty?"hearing":"quiet"});
	dirty=true;
}`,
	);
	await writeFile(exe, code, { mode: 0o700 });
	await writeFile(`${exe}.sha256`, createHash("sha256").update(code).digest("hex"));
	return { home, exe, starts: async () => (await readFile(join(root, "starts"), "utf8")).trim().split("\n") };
}
