import assert from "node:assert/strict";
import { join } from "node:path";
import type { Browser } from "@earendil-works/pi-roam/v1/testing";
import { placement } from "./placement.ts";

// A full page's check that the voice controls stand inside Pi's message box. With FREEHANDS_SHOTS
// naming a folder, the page as it stands is also saved there for a person to look at.
export async function placed(b: Browser, name: string) {
	assert.deepEqual(await b.evaluate(`(${placement})()`), [], name);
	const folder = process.env.FREEHANDS_SHOTS;
	if (folder) await b.screenshot(join(folder, `${name}.png`));
}
