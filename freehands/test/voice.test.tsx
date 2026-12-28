// roam-test: server test/voice.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { DESKTOP, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { PaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { SessionComposer } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { placement } from "../../test/placement.ts";
import { voiceSession } from "../../test/voice.node.ts";
import { Calls } from "../calls.ts";

const LIVE = "Live · Sends on pause · Talk to Pi";
async function setup(as: "owner" | "participant", options: Parameters<typeof componentPage>[0] = {}) {
	const page = await componentPage({ as, ...options });
	const session = await voiceSession(page.team);
	let escapes = 0;
	const show = (visible: boolean, target = session) =>
		page.render(
			<PaneShown value={visible}>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: it hears the keys Pi's composer panel would, whose Escape stops the agent. */}
				<div onKeyDown={(e) => e.key === "Escape" && escapes++}>
					<SessionComposer session={target} conversation={ROOT_CONVERSATION} />
				</div>
			</PaneShown>,
		);
	show(true);
	await page.loaded();
	return { page, show, escapes: () => escapes };
}
function captured(page: Awaited<ReturnType<typeof setup>>["page"]) {
	return page.calls.log.some((c) => c.contract === Calls.name && ["start", "listen"].includes(c.method));
}
for (const viewport of [DESKTOP, PHONE]) {
	it(`draws only the Record and Live icons in Pi's message box beside Send, ${viewport.width} wide`, async () => {
		const { page } = await setup("owner", { viewport });
		const live = await page.screen.findByRole("button", { name: LIVE });
		const mic = await page.screen.findByRole("button", { name: "Record" });
		assert.deepEqual(placement(), []);
		assert.equal(document.querySelectorAll("[data-freehands-voice]").length, 1);
		assert.ok(live.querySelector("[data-freehands-wave]") && !mic.querySelector("[data-freehands-wave]"));
		assert.ok(!document.querySelector("[data-freehands],[data-freehands-options],[data-freehands-settings]"));
		assert.match(mic.title, /^Record · Record up to 28 seconds\. Review before sending/);
		assert.match(live.title, /^Talk to Pi · Sends on pause\. .*Pi can use tools.*Right-click or press ↓/);
		assert.equal(live.getAttribute("aria-description"), live.title.replace("Talk to Pi · Sends on pause. ", ""));
		assert.ok(!captured(page));
	});
}
it("names and explains both icons in Italian", async () => {
	const { page } = await setup("owner", {
		language: "it",
		expectErrors: "Pi's own plugins have no Italian catalog and report each English fallback",
	});
	const mic = await page.screen.findByRole("button", { name: "Registra" });
	const live = await page.screen.findByRole("button", { name: "Live · Invio dopo la pausa · Parla con Pi" });
	assert.match(mic.title, /^Registra · Registra fino a 28 secondi\. Controlla prima di inviare/);
	assert.match(live.title, /^Parla con Pi · Invio dopo la pausa\. .*Pi può usare strumenti.*Clic destro o tasto ↓/);
	assert.deepEqual(placement(), []);
});
it("opens the provider choices from the Live icon by arrow key or right click, never a microphone", async () => {
	const { page, show } = await setup("owner");
	const live = await page.screen.findByRole("button", { name: LIVE });
	(await page.screen.findByRole("button", { name: "Record" })).focus();
	live.focus();
	await page.user.keyboard("{ArrowDown}");
	await page.screen.findByText(/instead of the Pi agent/);
	assert.ok(!page.screen.queryByText("English") && !page.screen.queryByText("Italiano"));
	assert.deepEqual(placement(), []);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === live));
	await waitFor(() => assert.ok(!document.querySelector("[data-freehands-settings]")));
	await page.user.click(live, "right");
	await page.screen.findByText(/instead of the Pi agent/);
	show(false);
	await waitFor(() => assert.ok(!document.querySelector("[data-freehands-settings]")));
	show(true);
	await page.screen.findByRole("button", { name: LIVE });
	assert.ok(!document.querySelector("[data-freehands-settings]"));
	assert.ok(!captured(page));
});
it("shows a failure above the icons, leaves the focus on the icon pressed and takes its Escape before Pi", async () => {
	// Every built-in the composer needs but Files, which Record attaches through.
	const builtIns = ["things", "transcript", "sessions", "harness", "layout", "preferences", "mentions"];
	const { page, escapes } = await setup("owner", { builtIns });
	const mic = await page.screen.findByRole("button", { name: "Record" });
	mic.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.ok(document.querySelector("[data-freehands-problem][data-open]")));
	const failure = document.querySelector("[data-freehands-problem][role=dialog] [role=alert]")?.textContent;
	assert.equal(failure, "Recording needs Files access on this conversation’s machine.");
	assert.ok(document.activeElement === mic);
	assert.deepEqual(placement(), []);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!document.querySelector("[data-freehands-problem]")));
	assert.ok(document.activeElement === mic);
	assert.equal(escapes(), 0);
	// With nothing of Freehands open, Escape is Pi's again.
	await page.user.keyboard("{Escape}");
	assert.equal(escapes(), 1);
	assert.ok(!page.calls.log.some((c) => c.contract === Calls.name));
});
it("does not offer a provider call to a non-owner even with send access", async () => {
	const { page } = await setup("participant");
	assert.ok(!document.querySelector("[data-freehands-mode],[data-freehands-voice],[data-freehands-record]"));
	assert.ok(!page.calls.log.some((c) => c.contract === Calls.name));
});
it("changing conversations closes the popup without authorizing the next one", async () => {
	const { page, show } = await setup("owner");
	const second = await voiceSession(page.team);
	await page.user.click(await page.screen.findByRole("button", { name: LIVE }), "right");
	await page.screen.findByText(/instead of the Pi agent/);
	show(true, second);
	await page.loaded();
	assert.ok(!document.querySelector("[data-freehands-settings]"));
	assert.ok(!captured(page));
});
