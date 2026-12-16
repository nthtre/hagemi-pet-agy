<div align="center">

<img src="assets/logo.png" width="112" alt="Hagemi">

# Hagemi Pet for Antigravity

A chibi Gemini catgirl who lives in your [Antigravity](https://antigravity.google) window, watches your agents work, and has opinions about it.

**English** · [简体中文](README.zh-CN.md)

<img src="docs/media/hello.webp" width="288" alt="Hagemi waves hello">

</div>

## She works alongside you

<table>
<tr>
<td width="300" align="center"><img src="docs/media/work.webp" width="240" alt="Reading, writing, running, searching and drawing"></td>
<td>

**She acts out what your agent is doing.** Reading files, writing code, running commands, searching the web, drawing images: each has its own pose. When an agent is stuck waiting for your answer, she waves you over.

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/reactions.webp" width="280" alt="Cheering, showing off and apologizing"></td>
<td>

**She reacts when a job ends.** A cheer for a finished task, a victory spin after a big one, and a flustered apology when something breaks, even when it was not her fault.

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/subagents.webp" width="270" alt="Tiny clones for each subagent"></td>
<td>

**Subagents are tiny Hagemis.** Each running subagent gets a little clone floating beside her. Run a lot of them and she gets very smug about it.

</td>
</tr>
</table>

## She keeps an eye on your quota

<table>
<tr>
<td width="300" align="center"><img src="docs/media/quota.webp" width="240" alt="Running low on dried fish, then a refill"></td>
<td>

**Quota is her dried fish.** As it runs low she droops and her fish dish appears, emptier as it drains. When the quota is about to reset she perks up, and when it refills: a gift box and a shower of fish.

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/status.webp" width="230" alt="Status panel with quota, the current chat and agents"></td>
<td>

**Hover over her** to see how much quota is left and when it resets, then the chat you are in: how full its context is, how fast the model is writing, how long it takes to start, and how many steps this turn has taken. Below that, how many agents are running.

</td>
</tr>
</table>

## She has feelings

<table>
<tr>
<td width="300" align="center"><img src="docs/media/touch.webp" width="240" alt="Head pats, pokes and a sulk"></td>
<td>

**Pat her head** and she purrs. **Poke her** and she goes from surprised to annoyed to puffed up to red hot, then sulks and ignores you. A head pat makes up for it.

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/drag.webp" width="360" alt="Dragging and throwing her"></td>
<td>

**Drag her anywhere.** Her hair and tail trail behind her. Throw her and she glides and bounces off the edges. Shake her hard and she gets dizzy.

</td>
</tr>
<tr>
<td width="300" align="center"><img src="docs/media/dock.webp" width="140" alt="Peeking from the window edge"></td>
<td>

**Tuck her into a window edge** and she hides there, peeking out when your cursor comes close.

</td>
</tr>
</table>

## She knows what time it is

- A different greeting for morning, noon, afternoon, evening and night.
- Up past 1am? She will tell you to sleep. Working for two hours straight? Time to stretch.
- Festival outfits on Halloween, Christmas, New Year, Chinese New Year, the Lantern, Dragon Boat and Mid-Autumn festivals, and National Day.
- A winter outfit from December 20 to February 20. Pick either outfit at any time in her settings, under Pet, and she keeps it on.
- Switch your agent to Claude or GPT and she gets jealous. Switch back and all is forgiven.

## She speaks English and 简体中文

<table>
<tr>
<td width="300" align="center"><img src="docs/media/language.webp" width="270" alt="A comment in Chinese"></td>
<td>

She follows Antigravity's language by default, or you can pick one.

</td>
</tr>
</table>

## Chat with her

<p align="center"><img src="docs/media/chat.webp" width="400" alt="Chatting with her in the chat window"></p>

Right-click her and choose **💬 Chat with Hagemi…**. Ask about your quota, your agents, or nothing in particular. She remembers the last 20 messages until you clear the chat. While she thinks she strikes a thinking pose, and she hops when she answers.

- **It uses your Antigravity models by default,** so there is no API key to set up. She tries the models in your list (**Settings → AI**) in order. If one is out of quota, rate-limited or overloaded, the next one takes over the whole conversation, and she tells you who answered. Click the model name in the chat header to switch at once; it moves to the top of your list. If you switch **AI source** to a custom provider under **Settings → AI**, chat messages and screenshots go to that provider instead.
- **📷 Look at screen** sends her a picture of your screen with the next message. It works when she floats on your desktop or over the app window. From inside the side pane she cannot see out.
- **Enter** sends, **Shift+Enter** starts a new line and **Esc** closes. Clicking elsewhere leaves the chat open, so you can read code while you talk.

Chat messages count toward your normal quota, like any other request. Her AI comment limits do not apply to chat, since you choose when to send.

## Install

You need the Antigravity **desktop app**. She does not appear in the CLI, the IDE extensions or the Remote Control web client.

Install her with the Antigravity CLI:

```bash
agy plugin install https://github.com/KCFindstr/hagemi-pet-agy
```

She lives in a side pane. To open it, choose **Extensions → Hagemi** from the **⋯** menu in the title bar, or from the **+** menu beside the side pane's tabs. She is listed within about 30 seconds of installing. If she is not, restart Antigravity once.

To remove her, turn her off first, then uninstall:

```bash
agy plugin disable hagemi-pet-agy
```

```bash
agy plugin uninstall hagemi-pet-agy
```

Her settings are kept in case she comes back.

### She vanished after Antigravity updated?

Copies installed before this fix cannot get into Antigravity 2.33 or later, so they cannot show you their update card either. Reinstall her once, and from then on she updates herself:

```bash
agy plugin disable hagemi-pet-agy
```

```bash
agy plugin uninstall hagemi-pet-agy
```

```bash
agy plugin install https://github.com/KCFindstr/hagemi-pet-agy
```

Her settings are kept.

### Let her float on your desktop

She can leave the pane and float anywhere on your desktop, over every app, in her own see-through window. Right-click her and choose **🪟 Float on the desktop…**, then **✨ Set up floating pet** in the card that opens. The one-time download is about 110 MB. It is the official [Electron](https://www.electronjs.org) build, checked against its published checksum, and it goes into her data folder, never into the plugin or your projects. The card also shows a command you can run yourself instead.

- Clicks go through to whatever is under the window, except on her and her panels.
- **Ctrl+Alt+H** (**⌃⌥H** on macOS) shows or hides her. If another app already uses it, she takes **Ctrl+Alt+Shift+H** instead, and her settings show which. Her tray icon can also move her to another display.
- While she floats, the side pane shows a small card to chat, open settings or call her back. **Back to the side pane** in her menu does the same.
- She closes with Antigravity, and comes back with it.

### Let her float over the whole window

Up to version 2.32, Antigravity opened a local debugging port, and she used it to float anywhere in the window. From 2.33 that port is off unless you start the app with `--remote-debugging-port=0`. When it is on, she leaves the pane and floats over the window again by herself:

- **Windows:** add ` --remote-debugging-port=0` to the end of **Target** in your Antigravity shortcut's properties.
- **macOS:** `open -a Antigravity --args --remote-debugging-port=0`
- **Linux:** `antigravity --remote-debugging-port=0`

This is optional, and it has a cost: while the port is open, any program on your computer can control the Antigravity window, including your signed-in session. That is why Antigravity turned it off. Only do it on a computer you trust.

## AI comments

Most of what she says is written by hand. For bigger moments, like a finished job, a failure or a quota change, she can ask a model for a fresh comment instead, marked with ✦. By default this uses your Antigravity account and counts toward your normal quota, with no API key to set up. Under **Settings → AI → AI source**, you can also switch both comments and chat to a custom **OpenAI-compatible**, **Anthropic**, or **Gemini** API (including local servers such as Ollama or LM Studio).

The defaults are generous but capped:

- **Models:** Gemini 4 Hydrogen (Low). Under **Settings → AI** you can list several models in the order to try them, for comments and chat alike. When one is out of quota (it rests 10 minutes), overloaded (2 minutes) or gone (6 hours), the next one answers. A sign-in or request error stops at once instead. After your list, she tries other Gemini models with quota left, unless you turn that off.
- **Custom providers:** Each provider saves its own Base URL, API key, and model under **Settings → AI**, and **Test API connection** checks the setup. You can also set the `HAGEMI_API_KEY` environment variable instead of saving a key. Any API key you enter in Settings is saved in plain text in her local `settings.json` file (it is never sent back to the renderer UI). Rate limits and the daily token budget still apply to custom comments; the Antigravity quota cutoff does not.
- **How often:** at most one comment every 2 minutes, 30 an hour and 300 a day.
- **Token budget:** 200,000 a day (estimated, including prompts and replies).
- **When:** only while the Antigravity window is in front. A model whose quota is below 10% is skipped.
- **Repeats:** never the same situation twice within 6 hours.

Turn AI off and she keeps every hand-written line.

### What the model sees

Set this under _What she can see_:

- **Only numbers and tool names:** counts, durations, quota and the time.
- **Also chat titles.**
- **Also short excerpts** (default): up to about 200 characters of your last message and 1000 of the agent's. Code blocks, links, file paths, long blobs and anything shaped like a credential are removed first.

Excerpts go to the model you selected, which may not be the one the conversation uses. When you choose a custom provider, comment excerpts, chat messages, and screenshots (**📷 Look at screen**) are sent directly to that provider's endpoint instead of Antigravity. Keystroke _timing_ is used to avoid talking over you; the keys themselves are never read. Nothing is stored except her settings (including any custom API key in plain text) and the daily tally.

## Settings

Right-click her for quick options, or choose **Settings…** for everything: language, size, animation quality, how chatty she is, whether she follows your cursor, the AI limits, and extra notes for her personality. Double-click her to make her say something.

**Quota hover delay** controls how long you hover before the quota overlay opens: 0–10,000 ms, with a default of 650 ms. Set it to **0** to open instantly.

**She keeps herself up to date.** She looks for a new GitHub release on startup and every 6 hours, installs it, and briefly restarts, keeping your settings and AI tally. Then she tells you which version she is now. To choose the moment yourself, turn off **Install new releases by myself**: **🐾 Check for updates…** in her right-click menu opens the update card, and **✨ Update me!** installs. Turn off **Check for updates every 6 hours** to check only by hand.

Updating herself needs a GitHub-installed copy and Git on your PATH. Local edits and separate local commits are protected; development checkouts and copies installed with `npm run install:local` should be updated manually.

<p align="center">
<img src="docs/media/menu.webp" width="250" alt="Right-click menu">&nbsp;&nbsp;&nbsp;
<img src="docs/media/settings.webp" width="360" alt="Settings panel">
</p>

## Good to know

- She lives in the desktop app. She keeps watching on your computer while you use Remote Control, but showing her in its web client would need a separate browser companion. See the [compatibility findings](docs/DEVELOPMENT.md#remote-control).
- She watches from the side, so she never slows your agents down.
- On the desktop she has her own window and keeps about the memory of one browser tab. Call her back to the pane to free it.
- She relies on parts of Antigravity that are not officially documented, so an Antigravity update could stop her from appearing or reacting. Nothing else in the app depends on her.
- Tested on Windows. macOS and Linux should work but have not been tried yet.

## All her poses

![Hagemi's poses](docs/poses.webp)

Curious how she works, or want to change her? See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Credits

Inspired by [CrossPet](https://github.com/lokicorvus/crosspet) by lokicorvus and contributors, a desktop pet that acts out what your AI is doing. CrossPet's code is under the [MIT License](https://github.com/lokicorvus/crosspet/blob/main/LICENSE) and its artwork, including the character art used here, is under [CC BY-NC-SA 4.0](https://github.com/lokicorvus/crosspet/blob/main/characters/LICENSE.md). You can also read this in the app: right-click her and choose **Settings…**.

## License

- **Code:** [MIT](LICENSE).
- **Art:** [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), from [CrossPet](https://github.com/lokicorvus/crosspet).

This is an unofficial fan project, not affiliated with Google. Thanks to lokicorvus and the CrossPet contributors for the art!
