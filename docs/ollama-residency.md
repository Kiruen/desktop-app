# Windows 上的 Ollama 常驻与故障验证

设置页的 Ollama 管理台每三秒读取一次服务报告的模型和显存。点击「验证实时推理」会向选中的常驻模型发送一条最多生成四个 token 的请求，列出应答时间。管理接口能返回模型时，生成进程仍可能已经退出。

## 2026-12-03 现场记录

| 时间（UTC+8） | 证据 |
|---|---|
| 20:37–21:16 | 服务日志有超过 45 秒的请求，既有客户端取消的 499，也有完成的 200。21:16 的两条请求分别耗时约 60 和 61 秒。请求有重叠，现有日志无法还原每条请求的排队与推理耗时。 |
| 21:18:08 | Windows 应用程序日志事件 1000 报告 llama-server.exe 异常 0xc0000409。服务日志在崩溃处记录未捕获的 std::bad_alloc。无法从该异常单独判断失败分配的内存类型或触发它的书页。 |
| 21:22 | 11434 仍只有一个 Ollama 服务监听进程。/api/ps 在 19 毫秒内返回模型，报告占用约 5.83 GB 显存；系统中已经没有生成子进程，GPU 全机实际用量约 2.44 GiB。两个极短直连请求分别等待 18 秒均未收到响应头。 |
| 恢复后 | 确认无有效生成连接后，通过原服务卸载失效模型记录，用 8192 上下文重新常驻。冷加载 51.36 秒。连续三个热请求首字分别 198、106 和 101 毫秒，总耗时分别 231、134 和 124 毫秒。这三个样本测量的是短指令。 |

## 恢复与复测

168 的 Ollama 设置为 `OLLAMA_MAX_LOADED_MODELS=1`、`OLLAMA_NUM_PARALLEL=1`、`OLLAMA_CONTEXT_LENGTH=16384` 和 `OLLAMA_KEEP_ALIVE=-1`。Windows 计划任务沿用登录触发和每三分钟运行，调用 scripts/ollama-resident.ps1 的部署副本，默认模型 qwen3.5:9b、端口 11434、上下文 16384。任务核对监听进程、生成子进程和活动连接。出现孤立的单模型驻留记录时，任务请求卸载该记录，然后发出 keep_alive=-1 的预热请求。恢复操作及时间写入脚本旁的 resident-recovery.log。健康轮询只查询服务状态。

运行 scripts/test-ollama-resident.ps1 可复测健康、冷启动、上下文不一致、子进程退出、有活动连接、其他模型及多模型等状态。核心队列的自动化用例位于 packages/core/src/ai/ollama-queue.test.ts，同一客户端的前台请求在排队中的预读和 OCR 之前获得模型。多个独立客户端仍共享服务端队列。

预热和卸载接口遵循 [Ollama 本地 FAQ](https://docs.ollama.com/faq#how-do-i-keep-a-model-loaded-in-memory-or-make-it-unload-immediately)。
