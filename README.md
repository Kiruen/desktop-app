# 使用指南

桌面端提供本地 PDF 阅读、朗读与说书。界面使用 React 和 TypeScript，原生窗口与文件操作由 Tauri 2 提供，书库保存在本机 SQLite 中。

- PDF 阅读支持导入、目录、翻页、缩放、文本选择、书签与阅读进度恢复。随程序一起构建的 PDF.js 资源可离线使用。
- 朗读沿用系统、Edge 及自定义语音服务的设置，支持选区和正文朗读、播放控制、语速与音色。
- 说书使用当前阅读内容生成口语化讲解，再通过选定语音播放。在设置中配置可用的模型后，可从阅读器工具栏进入。

## 本地运行

Windows 需要 Node.js 24、pnpm 9.15.0、Rust stable、Visual Studio C++ Build Tools 与 WebView2。
请在本地磁盘上的工作副本运行以下命令。Windows 的命令解释器无法直接将 UNC 共享路径用作工作目录。

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm tauri dev
```

## 验证与构建

```sh
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
cargo test --locked --manifest-path packages/app/src-tauri/Cargo.toml
pnpm tauri build --no-bundle
```

浏览器回归使用自动生成的 PDF、测试数据库与可控的语音和模型响应。真实语音与模型由本机设置决定。Windows 自动化在推送和拉取请求时运行。

## 许可

当前代码基于 GPL-3.0-or-later 许可的桌面阅读器移植并修改，原有版权声明见 [LICENSE](LICENSE)。内置阅读引擎的 MIT 许可见 [packages/foliate-js/LICENSE](packages/foliate-js/LICENSE)。
