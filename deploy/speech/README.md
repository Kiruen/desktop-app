# 局域网 GPU 语音

运行环境为 x86-64 Linux、Docker Compose、NVIDIA 容器运行时、CUDA 与 cuDNN 8。已在 Tesla P40 和 24 kHz 中文配音上验证。一个常驻 Kokoro v1.1 中英模型提供 103 个音色。

1. 下载 [Kokoro 中英模型](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2) 到服务目录，核对 SHA-256 为 `b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed` 后解压。模型目录内应有 `model.onnx`、`voices.bin` 和词典。
2. 下载 [Python 3.11 CUDA wheel](https://huggingface.co/csukuangfj2/sherpa-onnx-wheels/tree/main/cuda/1.12.40) 中的 Linux x86-64 文件，放在 Dockerfile 同目录，运行 `docker build -t local/reading-voice:cuda11 .`。Dockerfile 核验 wheel 的 SHA-256。
3. 将宿主机完整的 cuDNN 8 动态库和其依赖放到 `./cudnn8`，保留动态库的版本文件名；按驱动环境配置 Compose 中的 CUDA 目录。实际 P40 环境同时提供了 cuBLAS 12 和 CUDA 12 运行库，以满足所装 cuDNN 的链接依赖。
4. 在 `.env` 中将 `VOICE_BIND` 设置为服务端局域网地址，再运行 `docker compose up -d`。初始化时进行中文预热，成功后 `GET /v1/models` 会返回模型名称。用 `nvidia-smi` 与容器进程号核对显存。
5. 阅读器的语音朗读设置中选择兼容配音服务，填写 `http://服务器地址:8880/v1`，加载声音。选择 `kokoro-v1.1-zh`、音色（如 `zf_001`）和 WAV 格式。服务同时支持原始 PCM、0.5 到 2 倍语速。换音色或语速后会生成对应的音频缓存。

### 发音与质量回归

137 的中文音色先在自然语速下合成，再通过 libav 的 atempo 滤镜调整到指定速度。中文读音规则在 `pronunciation.py`，输入原文和屏幕字幕仍可用于逐句核对。运行 `python deploy/speech/test_pronunciation.py` 检查专名、上下文多音字、运算符、英文缩写、百分数、单位以及链接和版本号。

运行 `python deploy/speech/check_audio.py http://服务器地址:8880/v1` 测量男女声在 0.8、1.0、1.5 倍速的声音时长、首字节、有效音量和削波。设置 `READER_TEST_GPU_ASR=1` 后运行 `pnpm exec playwright test tests/voice-picker.spec.ts`，用本地识别服务分别转写源 WAV 和播放器实际输出，核对开头、实验室和末尾清晨三个词。

P40 上 24 次合成测得首字节中位 625 毫秒、P95 2203 毫秒、最大 4438 毫秒，同一设置重复四次时长最大相差 21 毫秒。实际 G2P 日志将“长三角”首字从 ㄓ ㄤ 3 校正为 ㄔ ㄤ 2。“长大后”首字仍是 ㄓ ㄤ 3。Whisper 能辨认整句中文、百分数、温度和速率；在中英混排中，Java 的词面仍有漏识，赋值偶尔转写为同音的“负值”。
