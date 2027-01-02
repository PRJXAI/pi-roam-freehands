import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("shows required steps before Install and renders the setup guides after installing the local folder", async () => {
	const { version } = JSON.parse(await readFile("package.json", "utf8"));
	// A checkout preview and the most recent published tag can differ.
	const stable = await readFile("README.md", "utf8");
	const command = stable.match(
		/^pi-roam plugin install https:\/\/github\.com\/PRJXAI\/pi-roam-freehands@v[\d.]+$/m,
	)?.[0];
	assert.ok(command);
	if (!version.includes("-")) assert.ok(command.endsWith(`@v${version}`));
	const page = await openPage(
		{
			plugins: [],
			as: owner,
			viewport: DESKTOP,
			leaveOut: ["onboarding"],
			ownServer: "Install Freehands via Add plugin on a fresh Pi",
		},
		ctx,
	);
	try {
		const b = page.browser;
		// Copy only the installable source, outside the checkout and its node_modules.
		const source = join(page.server.home, "freehands");
		await cp("freehands", source, { recursive: true });
		await page.open("/?app=pi.chrome.plugins");
		await b.click("[data-chrome-add-plugin]");
		await b.type("[data-chrome-add-plugin-sheet] input", source);
		await b.click("[data-chrome-add-plugin-look]");
		const preview = '[data-chrome-add-plugin-plugin="mauromedda.freehands"]';
		await b.wait(`!!document.querySelector('${preview}')`);
		const steps = await b.text(preview);
		for (const term of [
			"Plugins → Freehands",
			"existing conversation",
			"Record",
			"waveform",
			"Talk to Pi",
			"microphone",
			"Live call",
			"Codex",
			"API",
			"chat",
		])
			assert.ok(steps.includes(term), term);
		await b.click("[data-chrome-add-plugin-install]");
		await b.wait("!document.querySelector('[data-chrome-add-plugin-sheet]')");
		await b.click('a[href*="plugin/mauromedda.freehands"]');
		const readme = '[data-chrome-plugin-text="readme"]';
		await b.wait(`!!document.querySelector('${readme}')`);
		const guide = await b.text(readme);
		for (const step of [
			"Required setup",
			version,
			command,
			"node install-microphone.mjs --unpair",
			"pi-roam plugin install .",
			"prxjai.voice.speech",
			"node install-speech.mjs",
			"Send to Pi",
			"28 seconds",
			"Record",
			"WAV",
			"Talk to Pi",
			"Back to text",
			"Start live call",
			"Provider and model",
			"providers.json",
			"0600",
			"gpt-live-1.2",
			"transcriptionModel",
			"codex login status",
			"Privacy & Security",
			"End call",
			"Live · Microphone",
			"Live · Voice",
		])
			assert.ok(guide.includes(step), step);
		await b.size(PHONE);
		await b.click('[data-chrome-plugin-topic="italiano"]');
		const topic = '[data-chrome-plugin-text="topic"]';
		await b.wait(`!!document.querySelector('${topic}')`);
		const italian = await b.text(topic);
		for (const step of [
			"Configurazione obbligatoria",
			version,
			command,
			"node install-microphone.mjs --unpair",
			"pi-roam plugin install .",
			"prxjai.voice.speech",
			"node install-speech.mjs",
			"Registra",
			"Invia a Pi",
			"28 secondi",
			"WAV",
			"Parla con Pi",
			"Torna al testo",
			"Avvia chiamata Live",
			"Fornitore e modello",
			"providers.json",
			"0600",
			"gpt-live-1.2",
			"Chrome",
			"microfono",
			"Termina chiamata",
			"Live · Microfono",
			"Live · Voce",
		])
			assert.ok(italian.includes(step), step);

		await b.size(DESKTOP);
		await page.open("/?app=pi.coding.app");
		await b.click("[data-coding-rail] [data-coding-new]");
		await b.settled('[contenteditable="true"][role="textbox"]');
		assert.ok(await b.evaluate("!document.querySelector('[data-freehands],[data-freehands-voice]')"));
		assert.ok(await b.evaluate("!document.querySelector('[data-freehands-mode],[data-freehands-settings]')"));
		assert.deepEqual(page.server.errors, []);
		assert.deepEqual(page.server.pageErrors, []);
	} finally {
		await page.close(ctx);
	}
});
