"""OpenAI-compatible LAN speech service for a resident CUDA Kokoro model."""
import io
import json
import os
import threading
import time
import wave
from pathlib import Path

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

@app.post("/v1/audio/speech")
def speak(request: Speech):
    if request.model not in (model_id, "kokoro") or request.voice not in voices:
        raise HTTPException(422, "Unknown model or voice")
    if request.response_format not in ("wav","pcm"):
        raise HTTPException(422, "Supported formats: wav, pcm")
    with gate:
        started = time.perf_counter()
        audio = engine.generate(request.input, sid=voices.index(request.voice), speed=request.speed)
    samples = np.clip(np.asarray(audio.samples)*32767,-32768,32767).astype("<i2").tobytes()
    if not samples:
        raise HTTPException(422,"No speech produced")
    headers = {"X-Synthesis-Ms": str(round((time.perf_counter()-started)*1000))}
    if request.response_format=="pcm":
        return Response(samples,media_type="application/octet-stream",headers=headers)
    buf=io.BytesIO()
    with wave.open(buf,"wb") as output:
        output.setparams((1,2,audio.sample_rate,0,"NONE","not compressed"))
        output.writeframes(samples)
    return Response(buf.getvalue(),media_type="audio/wav",headers=headers)
