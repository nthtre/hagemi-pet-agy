<div align="center">

<img src="assets/logo.png" width="112" alt="哈基米">

# 哈基米桌宠 · Antigravity 插件

一只住在 [Antigravity](https://antigravity.google) 窗口里的 Q 版 Gemini 猫娘，看着你的代理干活，还很有自己的想法。

[English](README.md) · **简体中文**

<img src="docs/media/zhs/hello.webp" width="288" alt="哈基米打招呼">

</div>

## 她陪你一起干活

<table>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/work.webp" width="240" alt="看书、写字、跑命令、搜索和画画"></td>
<td>

**你的代理在做什么，她就演什么。** 读文件、写代码、跑命令、上网搜索、画图，各有各的姿势。代理等你回复时，她会招手叫你过来。

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/reactions.webp" width="280" alt="欢呼、得意和道歉"></td>
<td>

**任务结束时她会有反应。** 完成了就欢呼，大活干完转个圈庆祝，出错了就慌忙道歉，哪怕根本不是她的错。

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/subagents.webp" width="270" alt="每个子代理一只迷你分身"></td>
<td>

**子代理就是迷你哈基米。** 每个运行中的子代理都会变成一只小分身飘在她旁边。开得越多，她越得意。

</td>
</tr>
</table>

## 她帮你盯着额度

<table>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/quota.webp" width="240" alt="小鱼干快吃完了，然后补满"></td>
<td>

**额度就是她的小鱼干。** 额度变少时她会蔫下去，旁边出现鱼盘，鱼越来越少。额度快重置时她会打起精神，补满时：礼物盒加一场小鱼干雨。

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/status.webp" width="230" alt="显示额度、当前对话和代理的状态面板"></td>
<td>

**把鼠标停在她身上**，可以看到剩余额度和重置时间，以及当前对话的情况：上下文用了多少、模型写得多快、多久开始回复、这一轮走了多少步。最下面是正在运行的代理数量。

</td>
</tr>
</table>

## 她是有脾气的

<table>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/touch.webp" width="240" alt="摸头、戳她和生闷气"></td>
<td>

**摸摸头**她会呼噜。**一直戳她**，她会从吃惊到不耐烦，再到气鼓鼓，再到炸毛，最后生闷气不理你。摸摸头就好了。

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/drag.webp" width="360" alt="拖动和扔出去"></td>
<td>

**随便拖她到哪里。** 头发和尾巴会跟着飘。把她扔出去，她会滑行并在边缘反弹。使劲晃她会晕。

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/dock.webp" width="140" alt="从窗口边缘探头"></td>
<td>

**把她塞到窗口边缘**，她会躲在那里，鼠标靠近时探出头来。

</td>
</tr>
</table>

## 她知道现在几点

- 早上、中午、下午、傍晚和夜里各有不同的问候。
- 过了凌晨一点还在干活？她会催你睡觉。连续工作两小时？该伸个懒腰了。
- 万圣节、圣诞节、元旦、春节、元宵、端午、中秋和国庆都有节日装扮。
- 12 月 20 日到 2 月 20 日会自动换上冬装。也可以随时在设置的“桌宠”页里自己选，选定后不会再自动更换。
- 把代理换成 Claude 或 GPT，她会吃醋。换回来就原谅你。

## 她会说中文和英文

<table>
<tr>
<td width="300" align="center"><img src="docs/media/zhs/language.webp" width="270" alt="一条英文吐槽"></td>
<td>

默认跟随 Antigravity 的语言，也可以手动选择。

</td>
</tr>
</table>

## 和她聊天

<p align="center"><img src="docs/media/zhs/chat.webp" width="400" alt="在聊天窗口里和她聊天"></p>

右键点她，选择 **💬 和哈基米聊天…**。问问额度、问问代理，或者随便聊聊都行。清空之前，她会记住最近 20 条消息。思考时她会摆出思考的姿势，回答时会开心地蹦一下。

- **默认用的是你的 Antigravity 模型**，不需要配置 API Key。她按 **设置 → AI** 里的模型列表依次尝试；如果某个额度用完、被限流或过载，下一个会带着完整对话接手，并告诉你是谁回答的。点聊天窗口顶部的模型名可以立即切换，选中的模型会移到列表最前面。如果在 **设置 → AI** 中把「AI 来源」切换为自定义提供商，聊天消息和屏幕截图会改由该提供商处理。
- **📷 看看屏幕** 会把屏幕截图附在下一条消息里。她飘在桌面上或浮在应用窗口上时可用；在侧边窗格里她看不到外面。
- **Enter** 发送，**Shift+Enter** 换行，**Esc** 关闭。点别处不会关掉聊天，方便你边看代码边聊。

聊天消息和其他请求一样计入你的正常额度。AI 吐槽的限额不适用于聊天，因为什么时候发由你决定。

## 安装

需要 Antigravity **桌面应用**。她不会出现在 CLI、IDE 扩展和远程控制网页端里。

用 Antigravity CLI 安装：

```bash
agy plugin install https://github.com/KCFindstr/hagemi-pet-agy
```

她住在侧边窗格里。打开方法：在标题栏的 **⋯** 菜单，或侧边窗格标签旁的 **+** 菜单里，选择 **Extensions → Hagemi**。安装后大约 30 秒内就能在列表里找到她。如果没有，重启一次 Antigravity。

卸载时先关掉她，再卸载：

```bash
agy plugin disable hagemi-pet-agy
```

```bash
agy plugin uninstall hagemi-pet-agy
```

她的设置会保留，方便她回来。

### Antigravity 更新后她不见了？

这次修复之前安装的版本进不了 Antigravity 2.33 及以后的窗口，也就没法给你看更新卡片。重装一次，之后她就会自己更新：

```bash
agy plugin disable hagemi-pet-agy
```

```bash
agy plugin uninstall hagemi-pet-agy
```

```bash
agy plugin install https://github.com/KCFindstr/hagemi-pet-agy
```

她的设置会保留。

### 让她飘到桌面上

她可以离开窗格，用一个透明的独立窗口飘在桌面任意位置，浮在所有应用之上。右键点她，选择 **🪟 飘到桌面上…**，再在打开的卡片里点 **✨ 安装悬浮桌宠**。只需下载一次，约 110 MB。下载的是官方 [Electron](https://www.electronjs.org) 版本，会和官方公布的校验值核对，并放在她的数据目录里，不会放进插件或你的项目。卡片里也有一条命令，你可以自己运行。

- 点击会穿过窗口落到下面的应用上，只有点在她和她的面板上才算点她。
- **Ctrl+Alt+H**（macOS 上是 **⌃⌥H**）显示或隐藏她。如果别的应用已经占用了它，她会改用 **Ctrl+Alt+Shift+H**，设置里会显示实际用的是哪个。托盘图标还能把她移到另一块显示器上。
- 她飘在外面时，侧边窗格会显示一张小卡片，可以聊天、打开设置或叫她回来。菜单里的 **回到侧边栏** 也一样。
- 她跟着 Antigravity 一起关闭，也跟着它一起回来。

### 让她浮在整个窗口上

2.32 及以前，Antigravity 会打开一个本地调试端口，她借助它浮在窗口的任意位置。从 2.33 起，只有用 `--remote-debugging-port=0` 启动应用时才会打开这个端口。端口打开后，她会自己离开窗格，重新浮在窗口上：

- **Windows：** 在 Antigravity 快捷方式属性的 **目标** 末尾加上 ` --remote-debugging-port=0`。
- **macOS：** `open -a Antigravity --args --remote-debugging-port=0`
- **Linux：** `antigravity --remote-debugging-port=0`

这一步是可选的，也有代价：端口打开期间，你电脑上的任何程序都能控制 Antigravity 窗口，包括你已登录的会话。Antigravity 正是因此把它关掉的。只在你信任的电脑上这样做。

## AI 吐槽

她说的话大多是手写的台词。遇到大一点的时刻，比如任务完成、出错或额度变化，她会请模型现编一句吐槽，带 ✦ 标记。默认调用使用你的 Antigravity 账号，计入你的正常额度，不需要配置 API Key。你也可以在 **设置 → AI → AI 来源** 中，将吐槽和聊天切换为自定义的 **OpenAI 兼容**、**Anthropic** 或 **Gemini** 接口（也支持 Ollama、LM Studio 等本地服务）。

默认值比较宽松，但有上限：

- **模型：** Gemini 4 Hydrogen (Low)。在 **设置 → AI** 里可以按顺序列出多个模型，吐槽和聊天都会用。某个额度用完（休息 10 分钟）、过载（2 分钟）或不可用（6 小时）时，由下一个回答；登录或请求错误会立即停止。列表都失败后，还会尝试其他有额度的 Gemini 模型，这一项可以关掉。
- **自定义提供商：** 每个提供商都会在 **设置 → AI** 中独立保存各自的 API 地址、API Key 和模型名，可通过「测试 API 连接」验证连通性；也可以改用环境变量 `HAGEMI_API_KEY` 提供密钥而不落盘。如果你在设置中填写了 API Key，它会以**明文**保存在本地的 `settings.json` 文件中（但绝不会回传给渲染页面）。自定义提供商的吐槽仍受频率上限和每日 Token 预算约束，但不受 Antigravity 额度阈值限制。
- **频率：** 两次吐槽至少间隔 2 分钟，每小时最多 30 次，每天最多 300 次。
- **Token 预算：** 每天 200,000（估算值，包含提示词和回复）。
- **时机：** 只在 Antigravity 窗口在前台时调用。额度低于 10% 的模型会被跳过。
- **重复：** 同样的情况 6 小时内不会再问。

关掉 AI 后，所有手写台词依然都在。

### 模型能看到什么

在「她能看到什么」里设置：

- **只有数字和工具名：** 次数、时长、额度和时间。
- **加上对话标题。**
- **再加上简短摘录**（默认）：你最后一句话约 200 字以内，代理最后一句话约 1000 字以内。代码块、链接、文件路径、长串字符和形似密钥的内容会先被移除。

摘录会发给你选的模型，它不一定是当前对话正在用的模型。启用自定义提供商时，吐槽摘录、聊天内容和屏幕截图（**📷 看看屏幕**）都会直接发送到你配置的提供商接口，而不是 Antigravity。她只用按键的*时间*来避免打断你，绝不读取按键内容。除了设置（包含明文保存的自定义 API Key）和当天用量，什么都不保存。

## 设置

右键点她可以快速调整，选择 **设置…** 可以修改全部选项：语言、大小、动画质量、话量、目光跟随、AI 限制，以及额外的人设说明。双击她可以让她说句话。

**额度悬停延迟**控制鼠标停在她身上多久后打开额度面板，可设为 0–10,000 毫秒，默认 650 毫秒。设为 **0** 即可立即显示。

**她会自己保持最新。** 启动时及每 6 小时，她会去 GitHub 看有没有新版本，有就自动安装并短暂重启，保留你的设置和 AI 用量，回来后告诉你她现在是哪个版本。想自己决定什么时候更新，可以关闭 **自动安装新版本**：右键菜单里的 **🐾 检查更新…** 会打开更新卡片，点击 **✨ 帮我更新！** 安装。关闭 **每 6 小时检查更新** 则只手动检查。

自动更新需要从 GitHub 安装的副本，且 PATH 中可找到 Git。你自行修改过的内容会受到保护；开发目录及通过 `npm run install:local` 复制安装的版本请手动更新。

<p align="center">
<img src="docs/media/zhs/menu.webp" width="250" alt="右键菜单">&nbsp;&nbsp;&nbsp;
<img src="docs/media/zhs/settings.webp" width="360" alt="设置面板">
</p>

## 须知

- 她住在桌面应用里。使用远程控制时，她会在你的电脑上继续关注；要在网页端显示她，需要另做浏览器扩展或用户脚本。详见[兼容性调查](docs/DEVELOPMENT.md#remote-control)。
- 她从旁观察，不会拖慢你的代理。
- 在桌面上她有自己的窗口，大约占用一个浏览器标签页的内存。叫她回侧边窗格就能释放。
- 她用到了 Antigravity 未公开的部分，所以 Antigravity 更新后她可能不再出现或不再有反应。应用本身不依赖她。
- 已在 Windows 上测试。macOS 和 Linux 理论上可用，但还没试过。

## 她的全部姿势

![哈基米的姿势](docs/poses.webp)

想知道她的工作原理，或者想修改她？请看 [docs/DEVELOPMENT.zh-CN.md](docs/DEVELOPMENT.zh-CN.md)。

## 致谢

灵感来自 lokicorvus 及贡献者的 [CrossPet](https://github.com/lokicorvus/crosspet)，一款会跟着 AI 做动作的桌宠。CrossPet 的代码采用 [MIT 许可](https://github.com/lokicorvus/crosspet/blob/main/LICENSE)，美术（包括这里使用的角色美术）采用 [CC BY-NC-SA 4.0](https://github.com/lokicorvus/crosspet/blob/main/characters/LICENSE.md)。在应用里也能看到这些信息：右键点她，选择 **设置…**。

## 许可

- **代码：** [MIT](LICENSE)。
- **美术：** [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)，来自 [CrossPet](https://github.com/lokicorvus/crosspet)。

这是非官方同人项目，与 Google 无关。感谢 lokicorvus 和 CrossPet 贡献者的美术！
