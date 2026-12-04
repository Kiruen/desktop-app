"""Measure warmed speech over the LAN using only Python's standard library."""
import argparse
import array
import hashlib
import io
import json
import math
import statistics
import time
import urllib.request
import wave


def measure(opener, base, model, text, voice, speed):
    body = json.dumps({"model": model, "voice": voice, "speed": speed, "input": text, "response_format": "wav"}).encode()
    request = urllib.request.Request(base + "/audio/speech", data=body, headers={"Content-Type": "application/json"})
    started = time.monotonic()
    with opener.open(request, timeout=30) as response:
        first = response.read(1)
        first_ms = (time.monotonic() - started) * 1000
        data = first + response.read()
    with wave.open(io.BytesIO(data)) as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (24000, 1, 2)
        pcm = array.array("h", wav.readframes(wav.getnframes()))
        duration = len(pcm) / wav.getframerate()
    rms = math.sqrt(sum(n*n for n in pcm) / len(pcm))
    clipped = sum(abs(n) >= 32766 for n in pcm) / len(pcm)
    assert rms > 200 and clipped < .01, (voice, rms, clipped)
    return {"first_ms": round(first_ms), "seconds": round(duration, 3), "rms_dbfs": round(20*math.log10(rms/32768), 2),
            "clipped_pct": round(100*clipped, 4), "hash": hashlib.sha256(data).hexdigest()[:12]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("base", help="LAN service URL ending in /v1")
    parser.add_argument("--rounds", type=int, default=4)
    args = parser.parse_args()
    assert args.rounds >= 2
    base = args.base.rstrip("/")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(base+"/models", timeout=10) as result:
        model = json.load(result)["data"][0]["id"]
    with opener.open(base+"/audio/voices", timeout=10) as result:
        voices = json.load(result)["voices"]
    print("voices", len(voices), "model", model, flush=True)
    durations = {}
    for voice in ["zf_001", "zm_009"]:
        for speed in [.8, 1., 1.5]:
            runs = [measure(opener, base, model, "这片星空如此清澈。几天之后，她带着新的问题，回到了实验室。", voice, speed) for _ in range(args.rounds)]
            durations[voice,speed] = statistics.median(r["seconds"] for r in runs)
            jitter = max(r["seconds"] for r in runs) - min(r["seconds"] for r in runs)
            print(voice, speed, json.dumps(runs), flush=True)
            assert jitter < .25 * durations[voice,speed], (voice, speed, jitter)
        assert durations[voice,.8] > durations[voice,1.] > durations[voice,1.5]
