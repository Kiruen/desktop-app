# 局域网 GPU 语音

运行环境为 x86-64 Linux、Docker Compose、NVIDIA 容器运行时、CUDA 与 cuDNN 8。已在 Tesla P40 和 24 kHz 中文配音上验证。一个常驻 Kokoro v1.1 中英模型提供 103 个音色。

1. 下载 [Kokoro 中英模型](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2) 到服务目录，核对 SHA-256 为 `b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed` 后解压。模型目录内应有 `model.onnx`、`voices.bin` 和词典。
2. 下载 [Python 3.11 CUDA wheel](https://huggingface.co/csukuangfj2/sherpa-onnx-wheels/tree/main/cuda/1.12.40) 中的 Linux x86-64 文件，放在 Dockerfile 同目录，运行 `docker build -t local/reading-voice:cuda11 .`。Dockerfile 核验 wheel 的 SHA-256。
3. 将宿主机完整的 cuDNN 8 动态库和其依赖放到 `./cudnn8`，保留动态库的版本文件名；按驱动环境配置 Compose 中的 CUDA 目录。实际 P40 环境同时提供了 cuBLAS 12 和 CUDA 12 运行库，以满足所装 cuDNN 的链接依赖。
4. 在 `.env` 中将 `VOICE_BIND` 设置为服务端局域网地址，再运行 `docker compose up -d`。初始化时进行中文预热，成功后 `GET /v1/models` 会返回模型名称。用 `nvidia-smi` 与容器进程号核对显存。
5. 阅读器的语音朗读设置中选择兼容配音服务，填写 `http://服务器地址:8880/v1`，加载声音。选择 `kokoro-v1.1-zh`、音色（如 `zf_001`）和 WAV 格式。服务同时支持原始 PCM、0.5 到 2 倍语速。换音色或语速后会生成对应的音频缓存。
