"""OpenAI-compatible LAN speech service for a resident CUDA Kokoro model."""
import io
import json
import os
import re
import threading
import time
import wave
from pathlib import Path

from pronunciation import spoken_text

import av
import numpy as np
import sherpa_onnx
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field

root = Path(os.environ.get("MODEL_DIR", "/model"))
voices = json.loads(Path(__file__).with_name("voices.json").read_text())
model_id = "kokoro-v1.1-zh"
config = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=str(root / "model.onnx"), voices=str(root / "voices.bin"),
            tokens=str(root / "tokens.txt"), data_dir=str(root / "espeak-ng-data"),
            lexicon=",".join(str(root / name) for name in ["lexicon-zh.txt", "lexicon-us-en.txt"]),
            dict_dir=str(root / "dict")),
        num_threads=2, provider="cuda"),
    rule_fsts=",".join(str(p) for p in sorted(root.glob("*.fst"))))
engine = sherpa_onnx.OfflineTts(config)
gate = threading.Lock()
app = FastAPI()
engine.generate("语音服务已就绪。", sid=voices.index("zf_001"), speed=1)

class Speech(BaseModel):
    model: str = model_id
    input: str = Field(min_length=1, max_length=8000)
    voice: str = "zf_001"
    speed: float = Field(1, ge=.5, le=2)
    response_format: str = "wav"

@app.get("/v1/models")
def models():
    return {"data":[{"id":model_id,"object":"model"}]}

@app.get("/v1/audio/voices")
def catalog():
    return {"voices":voices}

def passages(text, limit=160):
    # Bound input to the duration predictor, including paragraphs with no full stop.
    while len(text) > limit:
        boundary = max((m.end() for m in re.finditer(r"[。！？.!?；;，,、\s]", text[:limit])), default=limit)
        yield text[:boundary]
        text = text[boundary:]
    if text:
        yield text


def adjust_tempo(pcm, sample_rate, rate):
    if rate == 1:
        return pcm.tobytes()
    frame = av.AudioFrame.from_ndarray(pcm.reshape(1, -1), format="s16", layout="mono")
    frame.sample_rate = sample_rate
    frame.pts = 0
    graph = av.filter.Graph()
    source = graph.add_abuffer(sample_rate=sample_rate, format="s16", layout="mono")
    tempo = graph.add("atempo", str(rate))
    output = graph.add("abuffersink")
    source.link_to(tempo)
    tempo.link_to(output)
    graph.configure()
    source.push(frame)
    source.push(None)
    parts = []
    try:
        while True:
            parts.append(output.pull().to_ndarray().tobytes())
    except av.error.EOFError:
        return b"".join(parts)


def speech_samples(text, voice, rate):
    sid = voices.index(voice)
    parts = []
    for part in passages(spoken_text(text, voice)):
        if not part.strip():
            continue
        with gate:
            audio = engine.generate(part, sid=sid, speed=1.0)
        parts.append(np.asarray(audio.samples, dtype=np.float32))
    if not parts:
        return b"", 24000
    # Preserve phonemes at faster listening rates by changing tempo after synthesis.
    pcm = np.clip(np.concatenate(parts) * 32767, -32768, 32767).astype("<i2")
    return adjust_tempo(pcm, audio.sample_rate, rate), audio.sample_rate


@app.post("/v1/audio/speech")
def speak(request: Speech):
    if request.model not in (model_id, "kokoro") or request.voice not in voices:
        raise HTTPException(422, "Unknown model or voice")
    if request.response_format not in ("wav","pcm"):
        raise HTTPException(422, "Supported formats: wav, pcm")
    started = time.perf_counter()
    samples, sample_rate = speech_samples(request.input, request.voice, request.speed)
    if not samples:
        raise HTTPException(422,"No speech produced")
    headers = {"X-Synthesis-Ms": str(round((time.perf_counter()-started)*1000))}
    if request.response_format=="pcm":
        return Response(samples,media_type="application/octet-stream",headers=headers)
    buf=io.BytesIO()
    with wave.open(buf,"wb") as output:
        output.setparams((1,2,sample_rate,0,"NONE","not compressed"))
        output.writeframes(samples)
    return Response(buf.getvalue(),media_type="audio/wav",headers=headers)
