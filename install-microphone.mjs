// Run explicitly as the Pi owner. Building and signing never launch the helper.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const name = "prxjai.voice.microphone";
const checksum = `${name}.sha256`;
const required = [name, checksum, "LICENSE"];

function trusted(dir, create = false, mask = 0o022) {
	const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) {
		if (create) fs.mkdirSync(dir, { mode: 0o700 });
		return create;
	}
	if (!stat.isDirectory() || stat.uid !== process.geteuid() || stat.mode & mask)
		throw new Error(`Insecure installation directory: ${dir}`);
	return true;
}

function digest(bin) {
	return createHash("sha256").update(fs.readFileSync(bin)).digest("hex");
}

function inspect(dir) {
	if (!trusted(dir, false, 0o077)) return;
	const files = fs.readdirSync(dir);
	if (
		!required.every((file) => files.includes(file)) ||
		files.some((file) => file !== "paired" && !required.includes(file))
	)
		throw new Error("Incomplete or unexpected microphone installation");
	for (const file of files) {
		const stat = fs.lstatSync(join(dir, file));
		if (
			!stat.isFile() ||
			stat.uid !== process.geteuid() ||
			stat.nlink !== 1 ||
			(stat.mode & 0o7777) !== (file === name ? 0o700 : 0o600) ||
			!stat.size ||
			stat.size > 32 * 1024 * 1024
		)
			throw new Error(`Invalid microphone installation file: ${file}`);
	}
	if (files.includes("paired") && !/^[a-f0-9]{64}$/.test(fs.readFileSync(join(dir, "paired"), "utf8")))
		throw new Error("Invalid microphone pairing");
	const bin = join(dir, name);
	const hash = digest(bin);
	if (fs.readFileSync(join(dir, checksum), "utf8") !== `${hash}\n`) throw new Error("Microphone checksum mismatch");
	execFileSync("/usr/bin/codesign", ["--verify", "--strict", bin]);
	return { files, hash };
}

function build(stage) {
	const bin = join(stage, name);
	execFileSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-parse-as-library",
			"-O",
			"microphone/Capture.swift",
			"-Xlinker",
			"-sectcreate",
			"-Xlinker",
			"__TEXT",
			"-Xlinker",
			"__info_plist",
			"-Xlinker",
			"microphone/Info.plist",
			"-o",
			bin,
		],
		{ cwd: import.meta.dirname, stdio: "inherit" },
	);
	execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", bin]);
	fs.chmodSync(bin, 0o700);
	fs.writeFileSync(join(stage, checksum), `${digest(bin)}\n`);
	fs.writeFileSync(join(stage, "LICENSE"), fs.readFileSync(join(import.meta.dirname, "LICENSE")));
}

function main() {
	const [action, ...extra] = process.argv.slice(2);
	if (process.platform !== "darwin" || extra.length || ![undefined, "--remove", "--unpair"].includes(action))
		throw new Error("Usage: node install-microphone.mjs [--remove | --unpair] (macOS)");
	process.umask(0o077);
	let root = homedir();
	if (!isAbsolute(root) || !trusted(root)) throw new Error("Invalid home directory");
	for (const part of [".local", "share", "pi-roam-freehands"]) {
		root = join(root, part);
		if (!trusted(root, !action)) return;
	}
	const dest = join(root, name);
	if (action) {
		const current = inspect(dest);
		if (!current) return;
		if (action === "--unpair") {
			if (current.files.includes("paired")) fs.unlinkSync(join(dest, "paired"));
		} else {
			for (const file of current.files) fs.unlinkSync(join(dest, file));
			fs.rmdirSync(dest);
		}
		return;
	}
	const stage = fs.mkdtempSync(join(root, ".microphone-"));
	try {
		build(stage);
		const { hash } = inspect(stage);
		const current = inspect(dest);
		if (!current) fs.renameSync(stage, dest);
		else {
			// Never replace the pin. An interrupted binary/checksum update fails closed.
			for (const file of hash === current.hash ? ["LICENSE"] : required)
				fs.renameSync(join(stage, file), join(dest, file));
		}
		console.log(`${name} installed. SHA-256: ${hash}`);
	} finally {
		fs.rmSync(stage, { recursive: true, force: true });
	}
}

if (import.meta.main) main();
