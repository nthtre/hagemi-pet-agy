# Fork 维护与上游同步指南

本文件记录当前 Fork 仓库相对于原版仓库的所有定制改动、冲突热点以及后续跟随原版升级的标准适配流程，方便长期维护与版本合并。

## 1. 仓库与基线信息

- **本 Fork（`origin`）**：`https://github.com/nthtre/hagemi-pet-agy.git`
- **原仓库（`upstream`）**：`https://github.com/KCFindstr/hagemi-pet-agy.git`
- **当前已同步基线**：`upstream/main` `35f9f2f`（Release `v0.2.6`）
- **向上游提交的 PR 分支**：`fix/win-occlusion-and-startup-duplicate-pet`（仅包含两个 Bug 修复，不含 Fork 专属特性）

---

## 2. 与原仓库的差异总览

本 Fork 相对 `upstream/main` 共包含三大块差异（可随时用 `git diff --stat upstream/main..HEAD` 核对）：

### 差异 A：自定义 AI API 提供商（Custom API Providers）

允许桌宠的自动吐槽与聊天绕过 Antigravity 内置额度，直接接入第三方或自建模型接口。

- **支持 Provider**：`antigravity`（原版默认）、`openai`（OpenAI 兼容协议）、`anthropic`、`gemini`。
- **新增设置字段**（`settings.ai`）：`provider`、`apiBaseUrl`、`apiKey`、`apiModel`。
- **安全与体验**：`apiKey` 在向渲染层广播的 `publicSettings()` 中做脱敏处理（仅暴露 `hasApiKey`），支持在设置面板中直接配置、测试连接，并补齐了自定义 API 的退避重置（`Brain.resetBackoff()`）与错误提示。
- **涉及文件**：
  - 新增：[sidecars/pet/lib/custom-api.mjs](../sidecars/pet/lib/custom-api.mjs)、[test/custom-api.test.mjs](../test/custom-api.test.mjs)
  - 修改：[sidecars/pet/lib/settings.mjs](../sidecars/pet/lib/settings.mjs)、[sidecars/pet/lib/brain.mjs](../sidecars/pet/lib/brain.mjs)、[sidecars/pet/lib/chat.mjs](../sidecars/pet/lib/chat.mjs)、[sidecars/pet/lib/lines.mjs](../sidecars/pet/lib/lines.mjs)、[sidecars/pet/main.mjs](../sidecars/pet/main.mjs)、[sidecars/pet/renderer/pet.js](../sidecars/pet/renderer/pet.js)、[sidecars/pet/renderer/styles.js](../sidecars/pet/renderer/styles.js)
  - 测试：[test/brain.test.mjs](../test/brain.test.mjs)、[test/chat.test.mjs](../test/chat.test.mjs)、[test/settings.test.mjs](../test/settings.test.mjs)

### 差异 B：Windows 原生 Rust + WebView2 桌宠壳

替代 Windows 下约 300 MB 的独立 Electron 运行时下载，改为约 1 MB 的轻量 Rust 壳复用系统 Edge WebView2。

- **运行策略**：
  - Windows 上若存在 `desktop/hagemi-desktop.exe`，`DesktopPet` 优先启动它（无需下载 Electron）。
  - 设置环境变量 `HAGEMI_DESKTOP_RUNTIME=electron` 或 `HAGEMI_ELECTRON=<路径>` 可随时回退到 Electron。
  - macOS / Linux 保持原版 Electron 行为不变。
- **窗口与交互特性**：
  - 完整实现与 `desktop/preload.cjs` 对齐的 `window.hagemiDesktop` 桥接（透明置顶、动态鼠标穿透、按需聚焦、系统托盘与多屏切换菜单、全局快捷键 `Ctrl+Alt+H`、Win32 GDI 截屏、宿主 PID 退出监听）。
  - 光标轮询降为 ~30Hz，并始终保留 `WS_EX_TOOLWINDOW`（隐藏任务栏/Alt+Tab，同时天然避免 Chrome 窗口遮挡白屏）。
- **涉及文件**：
  - 新增：[desktop-webview2/](../desktop-webview2/Cargo.toml)（Rust 源码与 `Cargo.lock`）、[desktop/hagemi-desktop.exe](../desktop/hagemi-desktop.exe)（预编译 Release 二进制）、[scripts/build-desktop-win.mjs](../scripts/build-desktop-win.mjs)
  - 修改：[package.json](../package.json)（新增 `build:desktop-win` 脚本）、[.gitignore](../.gitignore)（忽略 `desktop-webview2/target/`）、[sidecars/pet/lib/electron-setup.mjs](../sidecars/pet/lib/electron-setup.mjs)、[sidecars/pet/lib/desktop-pet.mjs](../sidecars/pet/lib/desktop-pet.mjs)、[test/desktop-pet.test.mjs](../test/desktop-pet.test.mjs)

### 差异 C：两个通用 Bug 修复（已向上游提交 PR）

> 若原仓库后续合入了 `fix/win-occlusion-and-startup-duplicate-pet` PR，在升级合并时这部分可直接采纳上游实现。

1. **Windows 点击/悬停悬浮桌宠导致浏览器网页白屏**（[desktop/main.mjs](../desktop/main.mjs)）
   - 原因：Electron 在 Windows 上调用 `setIgnoreMouseEvents(false)` 时会同时剥离 `WS_EX_TRANSPARENT` 和 `WS_EX_LAYERED`，导致 Chrome 的 `NativeWindowOcclusionTrackerWin` 把全工作区透明桌宠窗口误判为不透明全屏遮挡物，回收网页合成帧。
   - 修复：Windows 下保持 `NORMAL_OPACITY = 254 / 255`（窗口创建与 `hagemi:capture` 恢复时均使用该值），使 Electron 维持 `layered_ = true` 与 `LWA_ALPHA = 254 < 255`。
2. **Antigravity 刚启动时短暂出现两只桌宠**（[sidecars/pet/main.mjs](../sidecars/pet/main.mjs)、[sidecars/pet/lib/cdp.mjs](../sidecars/pet/lib/cdp.mjs)）
   - 原因：`bridge.start()` 早于 `panel.start()` → `placeHer()` → `bridge.setPaused(true)` 执行，且在途的 `RendererBridge.tick()` 未在 `await` 后重检 `this.paused`，导致 CDP 在桌面悬浮窗已启动的同时仍往 Antigravity 主窗口注入了第二只桌宠。
   - 修复：等 `panel.start()` 完成 `desktop.sync()` 与 `placeHer()` 后再启动 `bridge.start()`；同时在 `RendererBridge.attach()` / `tick()` 的各异步节点重检 `this.paused || this.stopped`，在 `finally` 中立即触发暂停清理。回归测试位于 [test/desktop-pet.test.mjs](../test/desktop-pet.test.mjs)。

---

## 3. 后续同步原版的冲突热点与注意事项

### 高频冲突文件（合并时重点检查）

| 文件 | 本 Fork 保留的逻辑 | 合并注意点 |
| :--- | :--- | :--- |
| `sidecars/pet/lib/settings.mjs` | `ai.provider / apiBaseUrl / apiKey / apiModel` 默认值与 `sanitize()`、`httpUrl()` 校验 | 保留上游新增的设置项，同时保留上述 4 个 `ai.*` 字段 |
| `sidecars/pet/lib/brain.mjs` | `isCustom` 分支（跳过 Antigravity 额度/模型列表直接调 `callCustomApi`）、`resetBackoff()` | 上游改动吐槽触发/上下文/退避时，核对 `isCustom` 路径是否仍能正确拿到新参数 |
| `sidecars/pet/lib/chat.mjs` | `isCustom` 聊天发送路径与错误分类 | 上游改动聊天消息格式或看屏幕逻辑时，同步检查自定义 API 的多轮消息/图片处理 |
| `sidecars/pet/main.mjs` | `publicSettings()` 对 `ai.apiKey` 脱敏、自定义 API 校验/测试消息、`panel.start()` 完成后再调用 `bridge.start()` | 确保绝不把明文 `apiKey` 下发给渲染器；确保 `bridge.start()` 不回退到 `panel.start()` 之前 |
| `sidecars/pet/renderer/pet.js` | 设置面板中自定义 API 控件（Provider 选择、Base URL、Key、Model、测试按钮）及中英文绑定 | 上游重构设置 UI 时最容易冲突，优先采纳上游布局结构再把自定义 API 区块迁回 |
| `sidecars/pet/lib/lines.mjs` | 自定义 API 相关的中英文 UI 文案和报错文案 | 保留两边的 key，不覆盖上游新增文案 |

### 关键接口同步提醒（WebView2 壳）

合并上游新版本后，务必查看 `desktop/preload.cjs` 和 `desktop/main.mjs` 是否有新增或变更的接口：

```powershell
git diff upstream/main -- desktop/preload.cjs desktop/main.mjs
```

如果上游给 `window.hagemiDesktop` 新增了方法、事件或托盘命令，需要同步更新：
1. [desktop-webview2/src/main.rs](../desktop-webview2/src/main.rs) 中的 `INIT_SCRIPT` 与 `UserEvent::Ipc` / 托盘菜单逻辑；
2. 重新执行 `npm run build:desktop-win` 更新 [desktop/hagemi-desktop.exe](../desktop/hagemi-desktop.exe)。

---

## 4. 升级适配标准流程（PowerShell）

当原仓库发布新版本时，按以下步骤操作：

```powershell
cd d:\Document\Antigravity\Coding\hagemi-pet-agy

# 1. 确保工作区干净并拉取上游最新提交
git status
git fetch upstream

# 2. 先预览上游变动（重点留意 desktop/ 和 sidecars/pet/）
git log --oneline HEAD..upstream/main
git diff --stat HEAD..upstream/main

# 3. 合并 upstream/main 到当前 main（推荐 merge 保留历史，避免强推）
git merge upstream/main
```

若出现冲突，按第 3 节的对照表逐个解决，然后验证并发布：

```powershell
# 4. 跑全量单元测试
npm test

# 5. 若上游改动了 desktop/preload.cjs 或桌面壳逻辑，同步更新 Rust 壳后重编
npm run build:desktop-win

# 6. 更新本文档顶部的「当前已同步基线」commit 与版本号后提交
git add -A
git commit -m "Merge upstream vX.Y.Z and adapt fork customizations"

# 7. 本地重装插件并实测（验证自定义 API、悬浮桌宠、点击穿透与看屏幕）
npm run install:local

# 8. 推送到自己的 fork
git push origin main
```

---

## 5. 常用命令速查

| 用途 | 命令 |
| :--- | :--- |
| 运行全部单元测试 | `npm test` |
| 编译 Windows WebView2 桌宠壳 | `npm run build:desktop-win` |
| 安装到本地 Antigravity | `npm run install:local` |
| 卸载本地安装的插件 | `npm run uninstall:local` |
| 查看与原仓库的全部文件差异 | `git diff --stat upstream/main..HEAD` |
| 临时切回 Electron 桌面壳调试 | 设置环境变量 `HAGEMI_DESKTOP_RUNTIME=electron` 后启动 |
