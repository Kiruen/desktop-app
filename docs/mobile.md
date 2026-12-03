# 手机适配与验证

## 当前可用的触屏界面

- 手机竖屏和低高度触屏横屏会把书库侧栏收成可展开的导航。选择分类或打开设置时收起导航，给书封和导入按钮留出空间。
- 阅读标签持续显示，可直接触摸返回书库。Android WebView 隐藏桌面窗口控制按钮。
- 设置面板适配动态视口和系统安全区，分类可横向滑动。书库操作按宽度换行，书封列数随可用空间调整。

## 验证记录

2026-12-03，0.6.0 工作区。运行 `pnpm build` 后，可用 `pnpm exec playwright test tests/mobile.spec.ts` 重跑。

|环境|实际操作|结果|
|---|---|---|
|Chromium 触屏模拟，360 × 800|展开书库、打开设置、选择 OCR、关闭设置、导入自制 PDF、点下一页、核对第二页文字、返回书库|通过|
|Chromium 触屏模拟，800 × 360|重复同一流程，检查页码控制和导入入口可见、页面无横向溢出|通过|
|134 真机 Redmi K60（23013RK75C）|无线 ADB 配对、已授权连接，查询 Android 15 和系统 WebView 151.0.7922.199|通过|
|134 真机运行应用|构建独立的 WebView 调试夹具，尝试用 ADB 安装|系统返回 `INSTALL_FAILED_USER_RESTRICTED`。手机上的应用交互待验证|
|Tauri Android 原生工具链|验证官方 NDK r27c 压缩包校验和，配置 SDK 36、Build Tools 36.0.0，安装 Rust 的 aarch64-linux-android 目标，在源码副本运行 `tauri android init --ci --skip-targets-install`|已生成 Android Studio 工程。arm64 调试包正在验证|

触屏模拟复用桌面测试的 SQLite、文件选择及本地文件桥接夹具，PDF 由实际渲染器打开。以上两项触屏用例合计 21.7 秒。手机配对码、调试私钥和用户测试用书不写入项目。

## Android 原生版待验项

|环节|要做的事|验收|
|---|---|---|
|打包与启动|在安装 NDK、SDK Build Tools、JDK 和 aarch64-linux-android 后，从 packages/app 运行 `pnpm tauri android init --ci`，再运行 `pnpm tauri android build --debug --target aarch64 --apk`。Rust 已配置 cdylib，桌面插件和窗口状态权限已按平台限定|从干净检出产出 arm64 APK，在 134 上冷启动并重开|
|导入与保存|用系统文件选择器取得 content URI，处理持久授权或复制到应用目录；核对 SQLite、字体、封面、导出和磁盘不足时的行为|两类真实 PDF 可导入、重开、批注并通过系统选择器导出|
|阅读与手势|测试系统返回、长按选文、双指缩放、浮窗拖动、软键盘、刘海安全区和旋转恢复位置|连续翻页、横竖屏切换、返回和恢复后，页码、字幕与坐标一致|
|语音与联网|验证 Android 音频焦点、蓝牙、来电、锁屏和后台回前台；移动浏览器的 localhost 指向手机，局域网模型、OCR 和配音需使用设备可达地址|读取实际模型、真实首音与时间分布，跳页只有目标页声音|
|学习操作|区分手机可用工具与需要桌面代理的 Codex、编辑器和文件系统操作，记录权限提示与产物位置|设备能力和历史记录可见，失败不阻断阅读|

SDK、NDK 和 Rust 目标的版本应与当前 Tauri CLI 生成的 Android 工程匹配。[Tauri 开发环境](https://v2.tauri.app/start/prerequisites/) · [Tauri 开发命令](https://v2.tauri.app/develop/)
