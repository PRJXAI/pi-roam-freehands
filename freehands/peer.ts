export type Peer = {
	close(): void;
	mute(): void;
	resume(): Promise<void>;
	send(event: Record<string, unknown>): boolean;
};

type Failure = "capture" | "network" | "playback" | "unsupported";

// One explicit Start. Only the caller can authorize an SDP exchange; no
// credentials, application commands or conversation state live here.
export function connectPeer(options: {
	protocol: "codex" | "live" | "realtime";
	negotiate: (offer: string, signal: AbortSignal) => Promise<string>;
	ready: () => void;
	event: (data: Record<string, unknown>) => void;
	failed: (reason: Failure) => void;
}): Peer {
	const abort = new AbortController();
	const { signal } = abort;
	let pc: RTCPeerConnection | undefined;
	let channel: RTCDataChannel | undefined;
	let sender: RTCRtpSender | undefined;
	let input: MediaStreamTrack | undefined;
	let remote: MediaStreamTrack | undefined;
	let audio: HTMLAudioElement | undefined;
	let deadline: ReturnType<typeof setTimeout>;
	let answered = false;
	let sessionStarted = options.protocol !== "live";
	let ready = false;
	let finalized = false;
	let generation = 0;
	let resuming: Promise<void> | undefined;

	function usable(track?: MediaStreamTrack) {
		return track?.readyState === "live" && !track.muted && !document.hidden;
	}
	function release() {
		// Invalidate outstanding permission and replaceTrack promises before stopping.
		generation++;
		resuming = undefined;
		const track = input;
		input = undefined;
		track?.stop();
	}
	function disconnect() {
		clearTimeout(deadline);
		const connection = pc;
		pc = undefined;
		connection?.close();
	}
	function end(reason?: Failure) {
		if (signal.aborted) return;
		abort.abort();
		clearTimeout(deadline);
		release();
		remote?.stop();
		if (audio) {
			audio.pause();
			audio.srcObject = null;
		}
		// Only Live has a finalization handshake. Keep the event channel,
		// never the microphone or playback, while waiting for session.closed.
		if (!reason && !finalized && options.protocol === "live" && channel?.readyState === "open") {
			try {
				channel.send(JSON.stringify({ type: "session.close" }));
				deadline = setTimeout(disconnect, 15_000);
				return;
			} catch {
				// The channel closed before the command could be sent.
			}
		}
		disconnect();
		if (reason) options.failed(reason);
	}
	function lost() {
		if (signal.aborted) disconnect();
		else end("network");
	}
	function message({ data }: MessageEvent) {
		try {
			const event = JSON.parse(data);
			if (!event || typeof event !== "object" || Array.isArray(event)) return lost();
			finalized = event.type === "session.closed";
			if (signal.aborted) {
				if (finalized) disconnect();
				return;
			}
			if (event.type === "session.started") {
				sessionStarted = true;
				check();
			}
			if (!signal.aborted) options.event(event);
			if (finalized) end();
		} catch {
			lost();
		}
	}
	function check() {
		if (signal.aborted || !pc) return;
		const broken = ["failed", "disconnected", "closed"];
		if (broken.includes(pc.connectionState) || broken.includes(pc.iceConnectionState)) return lost();
		if (
			!sessionStarted ||
			!answered ||
			ready ||
			pc.connectionState !== "connected" ||
			channel?.readyState !== "open" ||
			!remote
		)
			return;
		if (remote.readyState !== "live") return lost();
		if (input && !usable(input)) return end("capture");
		clearTimeout(deadline);
		ready = true;
		try {
			options.ready();
			if (input) input.enabled = true;
		} catch {
			lost();
		}
	}
	function playback({ track }: RTCTrackEvent) {
		if (signal.aborted || track.kind !== "audio" || remote) return track.stop();
		remote = track;
		track.onended = lost;
		if (track.readyState !== "live") return lost();
		try {
			audio = document.createElement("audio");
			audio.onerror = audio.onpause = () => end("playback");
			audio.srcObject = new MediaStream([track]);
			// play() may stay pending until the first spoken response.
			void audio.play().catch(() => end("playback"));
			check();
		} catch {
			end("playback");
		}
	}

	async function start(track: MediaStreamTrack) {
		const connection = new RTCPeerConnection();
		pc = connection;
		connection.onconnectionstatechange = connection.oniceconnectionstatechange = check;
		connection.ontrack = playback;
		sender = connection.addTrack(track);
		channel = connection.createDataChannel("oai-events");
		channel.onopen = check;
		channel.onclose = channel.onerror = lost;
		channel.onmessage = message;
		const offer = await connection.createOffer();
		if (signal.aborted) return;
		await connection.setLocalDescription(offer);
		if (signal.aborted) return;
		if (connection.iceGatheringState !== "complete") {
			await new Promise<void>((resolve) => {
				connection.onicegatheringstatechange = () => {
					if (connection.iceGatheringState === "complete") resolve();
				};
				signal.addEventListener("abort", () => resolve(), { once: true });
			});
		}
		if (signal.aborted) return;
		const sdp = connection.localDescription?.sdp;
		if (!sdp) return lost();
		const answer = await options.negotiate(sdp, signal);
		if (signal.aborted) return;
		await connection.setRemoteDescription({ type: "answer", sdp: answer });
		answered = true;
		check();
	}

	async function capture(id: number) {
		deadline = setTimeout(() => end("capture"), 30_000);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false });
			const [track] = stream.getAudioTracks();
			for (const other of stream.getTracks()) if (other !== track || id !== generation) other.stop();
			if (id !== generation) return;
			input = track;
			if (!usable(track)) return end("capture");
			track.enabled = false;
			track.onmute = track.onended = () => {
				if (input === track) end("capture");
			};
			if (!sender) {
				clearTimeout(deadline);
				deadline = setTimeout(lost, 30_000);
				void start(track).catch(lost);
				return;
			}
			await sender.replaceTrack(track);
			if (id !== generation) return;
			if (!usable(track)) return end("capture");
			clearTimeout(deadline);
			track.enabled = true;
		} catch {
			// getUserMedia can throw before the caller has received its Peer.
			queueMicrotask(() => {
				if (id === generation) end("capture");
			});
		}
	}
	if (
		!globalThis.navigator?.mediaDevices?.getUserMedia ||
		typeof RTCPeerConnection !== "function" ||
		typeof MediaStream !== "function"
	)
		queueMicrotask(() => end("unsupported"));
	else void capture(generation);

	return {
		close: () => end(),
		mute() {
			if (signal.aborted) return;
			if (!sender) return end("capture");
			if (ready) clearTimeout(deadline);
			const attached = !!input;
			release();
			if (attached) void sender.replaceTrack(null).catch(() => end("capture"));
		},
		resume() {
			if (signal.aborted || !ready) return Promise.resolve();
			if (!input && !resuming) resuming = capture(generation);
			return resuming ?? Promise.resolve();
		},
		send(event) {
			if (signal.aborted || channel?.readyState !== "open") return false;
			try {
				channel.send(JSON.stringify(event));
				return true;
			} catch {
				lost();
				return false;
			}
		},
	};
}
