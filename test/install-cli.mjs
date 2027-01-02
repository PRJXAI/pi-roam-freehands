// Install the exact Git checkout as a tagged plugin in a disposable, loopback-only Pi.
// Redirect only this child environment's Git URL. No GitHub credentials or existing Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const url = "https://github.com/PRJXAI/pi-roam-freehands";
const name = "mauromedda.freehands";
const home = mkdtempSync(join(tmpdir(), "freehands-cli-"));
const dir = join(home, "pi");
const mirror = join(home, "origin.git");
const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
function run(command, ...args) {
	return execFileSync(command, args, { env, encoding: "utf8", timeout: 120000 }).trim();
}
function pi(...args) {
	return run("pi-roam", ...args, "--dir", dir);
}
const read = (path) => readFileSync(path, "utf8");
const { version } = JSON.parse(read("package.json"));
const tag = `v${version}`;
let started = false;
try {
	const revision = run("git", "rev-parse", "HEAD");
	run("git", "clone", "-q", "--bare", "--no-hardlinks", ".", mirror);
	run("git", "--git-dir", mirror, "tag", "--force", tag, revision);
	run("git", "config", "--file", join(home, ".gitconfig"), `url.${pathToFileURL(mirror).href}.insteadOf`, url);
	pi("start", "--host", "127.0.0.1", "--port", "0");
	started = true;
	pi("plugin", "install", `${url}@${tag}`, "--yes");
	const { sources } = JSON.parse(pi("plugin", "sources", "--json"));
	const source = sources.find((s) => s.plugins.includes(name));
	assert.deepEqual(source.plugins, [name]);
	assert.equal(source.state.kind, "ready");
	assert.equal(source.running.commit, revision);
	assert.ok(source.pinned);
	const list = () => JSON.parse(pi("plugin", "list", "--json")).plugins.filter((p) => p.name === name);
	const [plugin] = list();
	assert.equal(plugin.state, "loaded");
	assert.equal(plugin.switch.on, true);
	const root = join(JSON.parse(pi("paths", "--json")).sources, source.repository);
	const manifest = JSON.parse(read(join(root, "freehands/plugin.json")));
	assert.equal(manifest.name, name);
	assert.equal(manifest.version, version);
	assert.equal(JSON.parse(read(join(root, "package.json"))).license, "MIT");
	assert.match(read(join(root, "LICENSE")), /^MIT License/);
	for (const file of [
		"install-speech.mjs",
		"install-microphone.mjs",
		"microphone/Info.plist",
		"microphone/Capture.swift",
		"speech/THIRD-PARTY-NOTICES.md",
		"speech/licenses/pi-roam-voice-MIT.txt",
		"speech/licenses/silero-vad-MIT.txt",
		"speech/licenses/CC-BY-4.0.txt",
		"speech/licenses/parakeet-NOTICE.txt",
		"speech/licenses/supertone-MIT.txt",
		"speech/licenses/rust-crates.txt",
	])
		assert.ok(read(join(root, file)).length, file);
	const vad = readFileSync(join(root, "speech/assets/silero.bin"));
	assert.equal(
		createHash("sha256").update(vad).digest("hex"),
		"215c9574948dc2f76aa2bcf4abf1a75f3d41e12fb9ffda61a43aaea22508aa36",
	);
	assert.ok(!existsSync(join(home, ".local/share/pi-roam-freehands")));
	pi("plugin", "remove", url);
	assert.deepEqual(list(), []);
	console.log(`Freehands ${tag} (${revision}) installed, enabled and removed via pi-roam plugin.`);
} finally {
	if (started) pi("stop");
	rmSync(home, { recursive: true, force: true });
}
