FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libsndfile1 && rm -rf /var/lib/apt/lists/*
COPY sherpa_onnx-1.12.40+cuda-cp311-cp311-linux_x86_64.whl /tmp/sherpa_onnx-1.12.40+cuda-cp311-cp311-linux_x86_64.whl
RUN echo "683d0090796256a761fe27a2f5b107f6dd9101887cf729ca20f02aa5c62495b6  /tmp/sherpa_onnx-1.12.40+cuda-cp311-cp311-linux_x86_64.whl" | sha256sum -c - && pip install --no-cache-dir fastapi uvicorn numpy av==18.1.1 /tmp/*.whl && rm /tmp/*.whl
ENTRYPOINT ["python"]
