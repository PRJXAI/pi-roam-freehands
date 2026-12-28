#!/usr/bin/env python3
"""Exercise the *release binary* on generated speech. No microphone or network."""

import argparse
import json
import math
from pathlib import Path
import random
import struct
import subprocess
from time import perf_counter as clock, sleep


READY = b'{"service":"prxjai.voice.speech","version":1,"state":"ready"}\n'
FRAME = 320  # 10 ms of 16 kHz PCM16LE


def require(condition, failure):
    if not condition:
        raise RuntimeError(failure)


def summary(values):
    values = sorted(values)
    return {"n": len(values), **{
        k: round(values[math.ceil(q * len(values)) - 1], 3)
        for k, q in [("p50", .50), ("p95", .95), ("max", 1)]
    }}


def run(args, clips):
    start = clock()
    child = subprocess.Popen([args.binary.resolve(), args.models.resolve()],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def request(op, pcm=b""):
        start = clock()
        child.stdin.write(struct.pack("<cI", op, len(pcm)) + pcm)
        child.stdin.flush()
        result = json.loads(child.stdout.readline())
        elapsed = (clock() - start) * 1000
        if result["state"] != "final":
            require(len(result) == 1, "unexpected partial result")
        return result, elapsed

    def check(result, lang, repetitions=1):
        require(result["state"] == "final", "no final")
        require(result["language"] == lang, "wrong language")
        keyword = "hear" if lang == "en" else "microfono"
        require(result["text"].lower().count(keyword) == repetitions, "incorrect transcript")

    def feed(pcm):
        return request(b"F", pcm)[0]["state"]

    def reset():
        require(request(b"R")[0] == {"state": "reset"}, "reset failed")

    try:
        require(child.stdout.readline() == READY, "failed to start")
        cold = (clock() - start) * 1000
        # No speech: synthetic white noise, silence, and the minimum F/C lengths.
        rng = random.Random(42)
        noise = b"".join(struct.pack("<h", rng.randint(-600, 600)) for _ in range(16000))
        for pcm in (bytes(2), noise, bytes(32000)):
            require(request(b"C", pcm)[0]["state"] == "unclear", "false clip detection")
            require(feed(pcm) == "quiet", "false speech start")
        reset()
        en = clips["en"]
        for i in range(0, len(en), FRAME):
            require(feed(en[i:i + FRAME]) in ("quiet", "hearing"), "early final")
        require(feed(bytes(12800)) == "hearing", "missing pause")
        reset()  # while a speculative decode can be in flight
        for _ in range(2):
            require(feed(bytes(32768)) == "quiet", "stale text after reset")
        # Whole recording: must keep both sides of a pause longer than the endpoint.
        check(request(b"C", en + bytes(48000) + en)[0], "en", 2)
        # One streaming turn with a short hesitation. The first guess must not escape.
        joined = en + bytes(12800) + en
        for i in range(0, len(joined), FRAME):
            require(feed(joined[i:i + FRAME]) in ("quiet", "hearing"), "split short pause")
        for _ in range(2):
            result = request(b"F", bytes(32768))[0]
            if result["state"] != "hearing":
                break
        check(result, "en", 2)
        # An overlong stream must never send a prefix or the tail after it.
        long = en * math.ceil(960000 / len(en))
        for i in range(0, len(long), 32768):
            state = feed(long[i:i + 32768])
            require(state in ("quiet", "hearing", "long"), "truncated overflow")
        require(state == "long" and feed(bytes(32768)) == "long", "overflow did not latch")
        reset()

        frames, finals, full, tails = [], [], [], []
        hits = 0
        stable = {}
        for _ in range(args.rounds):
            for lang, clip in clips.items():
                result, ms = request(b"C", clip)
                check(result, lang)
                require(not result["cached"], "clip reused speculative result")
                require(stable.setdefault((lang, "C"), result["text"]) == result["text"], "unstable clip")
                full.append(ms)
                hearing = False
                for is_tail, pcm in [(False, clip), (True, bytes(64000))]:
                    base = clock()
                    for i in range(0, len(pcm), FRAME):
                        if args.pace == "live" or (is_tail and args.pace == "pause"):
                            delay = base + i / 32000 - clock()
                            if delay > 0:
                                sleep(delay)
                        result, ms = request(b"F", pcm[i:i + FRAME])
                        if result["state"] == "final":
                            require(is_tail and hearing, "premature final")
                            check(result, lang)
                            require(stable.setdefault((lang, "F"), result["text"]) == result["text"], "unstable stream")
                            finals.append(ms)
                            tails.append((i + FRAME) / 32)
                            hits += result.get("cached", False)
                            break
                        require(result["state"] in ("quiet", "hearing"), "unexpected stream state")
                        hearing |= result["state"] == "hearing"
                        require(not hearing or result["state"] == "hearing", "lost speech")
                        frames.append(ms)
                require(result["state"] == "final", "missing final after silence")
        child.stdin.close()
        require(child.wait(timeout=10) == 0, "bad exit")
        require(not child.stdout.read() and not child.stderr.read(), "unexpected output")
        return {"pace": args.pace, "cold_ms": round(cold, 3), "frame_ms": summary(frames),
                "final_after_pause_ms": summary(finals), "full_clip_ms": summary(full),
                "silence_fed_ms": summary(tails), "cached": hits}
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("binary", "models", "en", "it"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--rounds", type=int, default=5, help="EN+IT pairs in one process")
    parser.add_argument("--pace", choices=["live", "pause", "none"], default="pause")
    args = parser.parse_args()
    clips = {"en": args.en.read_bytes(), "it": args.it.read_bytes()}
    require(args.rounds >= 1, "need at least one pair")
    for clip in clips.values():
        require(0 < len(clip) <= 320000 and len(clip) % 2 == 0, "bad fixture")
    print(json.dumps(run(args, clips), indent=2))
