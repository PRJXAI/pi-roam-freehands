// Read prose, not code blocks, link destinations or Markdown punctuation. Never render HTML.
export function spokenText(text: string) {
	let fence = "";
	const lines: string[] = [];
	for (const line of text.split("\n")) {
		const body = line.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?/, "");
		const marker = body.match(/^(?:`{3,}|~{3,})/)?.[0];
		if (fence) {
			if (marker?.startsWith(fence) && !body.slice(marker.length).trim()) fence = "";
		} else if (marker) fence = marker;
		else lines.push(line);
	}
	return lines
		.join("\n")
		.replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/https?:\/\/\S+/gi, " ")
		.replace(/^\s*(?:#+|>|[-*+])\s+/gm, "")
		.replace(/[`*~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export function canSpeak() {
	return Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance);
}

/** Short utterances avoid the long-utterance stall of some browser voices. */
export function speak(text: string, language: string, finish: (ok: boolean) => void) {
	const synth = window.speechSynthesis;
	let voice: SpeechSynthesisVoice | undefined;
	let attempts = 0;
	let cancelled = false;
	let pending: SpeechSynthesisUtterance | undefined;
	let timer: number | undefined;
	let remaining = text;
	function cancel() {
		cancelled = true;
		window.clearTimeout(timer);
		if (!pending) return;
		pending = undefined;
		try {
			synth.cancel();
		} catch {
			/* The page may already be closing. */
		}
	}
	function next() {
		if (cancelled) return;
		if (!remaining) {
			// Leave time for the last sound to clear the microphone.
			timer = window.setTimeout(() => finish(true), 350);
			return;
		}
		if (document.hidden || !canSpeak()) return finish(false);
		// WebKit/Chromium may populate local voices asynchronously or still
		// report "speaking" just after the previous piece's end event.
		try {
			if (!voice) {
				const voices = synth
					.getVoices()
					.filter((v) => v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === language);
				voice = voices.find((v) => v.default) ?? voices.find((v) => /^(Alice|Samantha)$/.test(v.name)) ?? voices[0];
			}
			if (!voice || synth.speaking || synth.pending || synth.paused) {
				if (++attempts > 20) return finish(false);
				timer = window.setTimeout(next, 100);
				return;
			}
		} catch {
			return finish(false);
		}
		attempts = 0;
		const end = remaining.length <= 180 ? remaining.length : remaining.lastIndexOf(" ", 180);
		const length = end > 0 ? end : 180;
		try {
			const piece = new SpeechSynthesisUtterance(remaining.slice(0, length));
			remaining = remaining.slice(length).trimStart();
			piece.voice = voice;
			piece.lang = voice.lang;
			pending = piece;
			piece.onend = () => {
				if (pending !== piece) return;
				pending = undefined;
				window.clearTimeout(timer);
				timer = window.setTimeout(next, 0);
			};
			piece.onerror = () => {
				if (pending !== piece) return;
				pending = undefined;
				window.clearTimeout(timer);
				finish(false);
			};
			timer = window.setTimeout(() => {
				cancel();
				finish(false);
			}, 45_000);
			synth.speak(piece);
		} catch {
			cancel();
			finish(false);
		}
	}
	next();
	return cancel;
}
