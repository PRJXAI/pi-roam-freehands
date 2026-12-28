// Run explicitly as the Pi owner, never from a browser request or an install hook.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const name = "prxjai.voice.speech";
const model = "parakeet-tdt-0.6b-v3-Q8_0.gguf";
const url =
	"https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/d8d8c32cb2017c57e5307767343e97870f8a7f53/parakeet-tdt-0.6b-v3-Q8_0.gguf";
const expected = "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7";
const [local, ...extra] = process.argv.slice(2);
if (extra.length || local?.startsWith("-") || !process.geteuid)
	throw new Error("Usage: node install-speech.mjs [local-gguf-path] (macOS or Linux)");
process.umask(0o077);
async function digest(file) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}
async function trusted(dir) {
	try {
		await mkdir(dir, { mode: 0o700 });
	} catch (e) {
		if (e.code !== "EEXIST") throw e;
	}
	const s = await lstat(dir);
	if (!s.isDirectory() || s.uid !== process.geteuid() || s.mode & 0o022)
		throw new Error("Insecure installation directory");
	return dir;
}
async function verify(file) {
	const st = await lstat(file);
	if (
		!st.isFile() ||
		st.uid !== process.geteuid() ||
		st.mode & 0o022 ||
		st.size !== 739508576 ||
		(await digest(file)) !== expected
	)
		throw new Error("Parakeet verification failed");
}
const localDir = await trusted(join(homedir(), ".local"));
const share = await trusted(join(localDir, "share"));
const root = await trusted(join(share, "pi-roam-freehands"));
const source = join(import.meta.dirname, "speech");
const dest = join(root, name);
const stage = await mkdtemp(join(root, ".install-"));
try {
	const bin = join(stage, name);
	const target = join(stage, "build");
	execFileSync(
		"cargo",
		["build", "--manifest-path", join(source, "Cargo.toml"), "--locked", "--release", "--target-dir", target],
		{ stdio: "inherit" },
	);
	await copyFile(join(target, "release", "freehands-speech"), bin);
	await chmod(bin, 0o700);
	await rm(target, { recursive: true });
	await writeFile(`${bin}.sha256`, `${await digest(bin)}\n`);
	await copyFile(join(import.meta.dirname, "LICENSE"), join(stage, "LICENSE"));
	const notices = [
		"THIRD-PARTY-NOTICES.md",
		...(await readdir(join(source, "licenses"))).map((file) => join("licenses", file)),
	];
	await mkdir(join(stage, "licenses"));
	for (const path of notices) await copyFile(join(source, path), join(stage, path));
	const exists = await lstat(dest).then(
		() => true,
		(e) => {
			if (e.code === "ENOENT") return false;
			throw e;
		},
	);
	if (exists) {
		await trusted(dest);
		const path = await trusted(join(await trusted(join(dest, "models")), "parakeet"));
		await verify(join(path, model));
		await trusted(join(dest, "licenses"));
		for (const path of ["LICENSE", ...notices]) await rename(join(stage, path), join(dest, path));
		// Never overwrite memory-mapped weights. A mixed executable/checksum pair fails closed.
		await rename(bin, join(dest, name));
		await rename(`${bin}.sha256`, join(dest, `${name}.sha256`));
	} else {
		const dir = join(stage, "models/parakeet");
		await mkdir(dir, { recursive: true });
		const weights = join(dir, model);
		if (local) await copyFile(resolve(local), weights);
		else {
			console.log("Downloading Parakeet TDT 0.6B v3 (740 MB, NVIDIA CC BY 4.0) from Hugging Face…");
			execFileSync(
				"curl",
				[
					"-q",
					"--fail",
					"--show-error",
					"--silent",
					"--location",
					"--proto",
					"=https",
					"--proto-redir",
					"=https",
					"--retry",
					"3",
					"--max-filesize",
					"739508576",
					"--max-time",
					"1800",
					"-o",
					weights,
					url,
				],
				{ stdio: "inherit" },
			);
		}
		await chmod(weights, 0o600);
		await verify(weights);
		await rename(stage, dest);
	}
	console.log(`${name} installed. Models load on a local voice request only.`);
} finally {
	await rm(stage, { recursive: true, force: true });
}
