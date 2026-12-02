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

## 获取更新

在共享目录双击 `update.cmd` 即可从当前分支的远端拉取代码。脚本只执行 Git 快进更新，遇到冲突会保留本地改动并显示原因。从命令行调用时可传入 `--no-pause`。

Windows x64 二进制文件在本仓库的 GitHub Releases 下载。每个版本提供绿色 EXE、NSIS 安装包和 SHA-256 校验清单。绿色版可以直接运行，运行环境需有 WebView2。

## 发布版本

采用 `主版本.次版本.修订版`。不兼容的变更用 `major`，向后兼容的新功能用 `minor`，修复用 `patch`。例如从 `1.2.3` 开始，三种提升分别得到 `2.0.0`、`1.3.0`、`1.2.4`。

```sh
node scripts/version.mjs patch
git add packages/app/package.json packages/app/src-tauri/tauri.conf.json packages/app/src-tauri/Cargo.toml packages/app/src-tauri/Cargo.lock
git commit -m "Bump application version"
git push origin main
```

脚本同步前端、Tauri、Rust 清单和 Rust 锁文件的版本。每次向 `main` 推送新版本后，GitHub Actions 先运行核心测试、浏览器回归和 Rust 测试，再构建 Windows x64 绿色版及安装包，并自动发布到对应的 `v主.次.修订` 标签。已用过的版本号会在构建前被拒绝。首次发布使用现有版本号。

## 许可

当前代码基于 GPL-3.0-or-later 许可的桌面阅读器移植并修改，原有版权声明见 [LICENSE](LICENSE)。内置阅读引擎的 MIT 许可见 [packages/foliate-js/LICENSE](packages/foliate-js/LICENSE)。
