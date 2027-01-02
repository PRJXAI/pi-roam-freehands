// What "icons inside Pi's message box, beside Send" means, measured in a page that draws Pi's own composer.
// Self-contained: a component test calls it, a full page evaluates its source. Answers the rules that failed.
export function placement(): string[] {
	const field = document.querySelector("[data-composer-field]");
	const send = document.querySelector("[data-composer-send], [data-composer-stop]");
	const attach = document.querySelector("[data-composer-attach]");
	const groups = document.querySelectorAll("[data-freehands-mode]");
	const group = groups[0];
	if (!field || !send || !group || groups.length !== 1) return ["one voice group, Pi's message box and its Send"];
	const failed: string[] = [];
	const box = field.getBoundingClientRect();
	const row = send.getBoundingClientRect();
	const own = group.getBoundingClientRect();
	const controls = [...group.querySelectorAll("button")];
	const chip = group.querySelector("[data-freehands-attachment]");
	const parts: [string, Element | null][] = [
		["the voice group", group],
		["Send", send],
		["Attach", attach],
		...controls.map((c): [string, Element] => [c.getAttribute("aria-label") ?? "a control", c]),
	];
	for (const [name, element] of parts) {
		if (!element) continue;
		const r = element.getBoundingClientRect();
		const inside = r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
		if (!inside || !field.contains(element)) failed.push(`${name} is inside the message box`);
		if (Math.abs(r.top + r.bottom - row.top - row.bottom) > 1) failed.push(`${name} is on Send's row`);
		if (element === group) continue;
		const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
		const whole = chip?.contains(element)
			? r.width >= 16 && r.height >= 16
			: Math.abs(r.width - row.width) < 1 && Math.abs(r.height - row.height) < 1 && r.width === r.height;
		if (!whole || !element.contains(hit)) failed.push(`${name} is a complete, clickable control`);
	}
	if (Math.abs(row.left - own.right - Number.parseFloat(getComputedStyle(group).columnGap)) > 1)
		failed.push("the voice group ends one gap before Send");
	if (attach && attach.getBoundingClientRect().right > own.left)
		failed.push("Attach keeps its place before the group");
	if (field.scrollWidth > field.clientWidth) failed.push("the message box does not overflow");
	for (const control of controls) {
		const named = control.getAttribute("aria-label") && control.title;
		if (chip?.contains(control)) {
			if (!named || !control.querySelector("svg")) failed.push("the recording has labelled controls");
			continue;
		}
		if (!control.matches("[data-icon-button]") || !control.querySelector("svg") || control.textContent || !named)
			failed.push(`${control.getAttribute("aria-label")} is a named, titled icon without text`);
	}
	// Only elapsed time or the finished attachment draws text in these states.
	const words = document.createTreeWalker(group, NodeFilter.SHOW_TEXT);
	let drawn = "";
	while (words.nextNode()) {
		const r = words.currentNode.parentElement?.getBoundingClientRect();
		if (r && r.width > 1 && r.height > 1) drawn += words.currentNode.textContent;
	}
	if (chip) {
		if (
			!/^Voice\.wav · 0:[0-2]\d$/.test(drawn) ||
			controls.length !== 2 ||
			!chip.querySelector("[data-freehands-open]") ||
			!chip.querySelector("[data-freehands-hangup]")
		)
			failed.push("filename, duration, review and discard are visible inside the field");
	} else if (!/^(\d:\d\d)?$/.test(drawn)) failed.push(`the voice group draws no words: ${drawn}`);
	const resting = controls.map((c) => c.getAttributeNames().find((n) => n.startsWith("data-freehands")));
	if (group.matches('[data-freehands-mode="text"]') && `${resting}` !== "data-freehands-record,data-freehands-voice")
		failed.push(`at rest only Record and Live show: ${resting}`);
	const outside = [...document.querySelectorAll("*")].filter(
		(e) =>
			e.getAttributeNames().some((n) => n.startsWith("data-freehands")) &&
			!field.contains(e) &&
			!e.closest("[role=dialog]"),
	);
	if (outside.length) failed.push("nothing of Freehands is outside the message box and its popup");
	return failed;
}
