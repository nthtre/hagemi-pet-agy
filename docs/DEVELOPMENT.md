# How Hagemi works

Notes for anyone who wants to change her. For what she does and how to install her, see the [README](../README.md).

## How it works

```
Antigravity
├── language server ──┐  session list, conversation steps, quota, model list, model-call timings, one-line completions
│                      ▼
│              sidecars/pet/main.mjs   monitor → director → brain, stats
│                 │                │
│                 │                ▼  HTTP: long polls and posts (lib/panel.mjs)
│                 │         side pane ── sidecar web view ── the same renderer
│                 │         desktop ── Electron window (desktop/) ── the same renderer
│                 ▼  Chrome DevTools Protocol, isolated world (only with --remote-debugging-port)
└── app window ── closed shadow DOM ── WebGL mesh rig + canvas particles + bubble
```

- **Rendering:** each pose is one texture on a dense mesh. Soft weights derived from per-pose landmarks bend hair, ears, head and legs, with springs for follow-through and a head-turn parallax. The tail is cut along its ink into its own layer, so swishing it never drags the hair beside it, and what it was covering is painted in with [LaMa](https://huggingface.co/Carve/LaMa-ONNX), then refined with [Animagine XL 4.0](https://huggingface.co/cagliostrolab/animagine-xl-4.0) on most poses. Gems keep their own outlines when the tail moves. Blinks are painted patches warped through the same mesh, and pose changes are short crossfades.
- **Behavior:** the sidecar polls every 2 seconds while agents run and every 4 seconds otherwise, and only fetches the new steps of running conversations (`GetCascadeTrajectorySteps` with a `stepOffset`). A step still in progress is fetched again until it finishes, but never more than 6 steps back, since the call has no end limit and each step can carry a whole file. She pauses rendering while the window is hidden.
- **Hit-testing:** each pose carries a simplified outline of her silhouette (`HAGEMI.silhouette` in `renderer/rig.js`), used as the hit box's `clip-path`. The browser does the hit-testing, so clicks on her work even over a plugin's cross-origin iframe, and clicks beside her fall through.
- **Isolation:** floating, the pet runs in an isolated world inside a closed shadow root, so she cannot touch the app's JavaScript or styles, and it is removed cleanly when the sidecar stops. In the side pane she has a page of her own.

### Where she lives

Antigravity documents hooks and sidecars, but no way for a plugin to draw over the app, and hooks run a process inside the agent loop for every tool call. So this plugin reads activity from the side, so it can never slow your agent down, and uses undocumented local APIs: `GetAllCascadeTrajectories`, `GetCascadeTrajectorySteps`, `RetrieveUserQuotaSummary`, `GetCascadeTrajectoryGeneratorMetadata`, `GetModelResponse` and others.

She can show up in three places, and the sidecar picks one by itself:

- **The side pane** (default). The sidecar declares a web view (`has_web_ui`, entrypoint `SIDECAR_UI_ENTRYPOINT_AUX_PANE` in `sidecar.json`), the documented way for a plugin to show UI. The host frames `lib/panel.mjs`'s page through a gateway that checks a token on every request, so the page copies the token from its own address onto each request. The same renderer runs there, with `embedded: true`; messages travel as long polls and posts instead of the DevTools binding, because ordinary requests are all the gateway is known to pass. The page also loads the host's sidecar `preload.js`, for theme colours and app shortcuts. A frame cannot see focus or typing elsewhere in the app, so in the pane she reports being in view and naps on the agents' idleness alone.
- **Floating over the window**, when the window's DevTools port is open. Up to 2.32 Antigravity opened that port for its own browser tools and recorded it in `DevToolsActivePort`. From 2.33 it opens it only when started with `--remote-debugging-port`, and deletes a stale `DevToolsActivePort` otherwise. While she floats, the pane shows a note instead of a second pet, and reloads into her when the port goes away. The pane and the window remember separate spots (`panelPosition` and `position`).
- **Floating on the desktop**, when the user turned it on (`desktopFloat`, the default) and Electron is set up. Electron is not part of the plugin: `scripts/setup-desktop.mjs`, or the settings card through `lib/electron-setup.mjs`, downloads the version pinned in `desktop/package.json` from GitHub (npmmirror as a fallback, `ELECTRON_MIRROR` to override), checks it against `SHASUMS256.txt`, and unpacks it into `<dataDir>/desktop-runtime`. `lib/desktop-pet.mjs` starts `desktop/main.mjs` with the panel server's port and token, and it loads the same page as the pane with `?host=desktop`. The window is transparent, covers the work area, never takes focus unless chat or settings is open, and ignores the mouse. The renderer asks it to catch the mouse only while the cursor is over her (`root.elementFromPoint`) or a menu is open, so clicks fall through everywhere else. The window watches the sidecar's process and exits with it; three crashes within two minutes send her back to the pane. While she floats, CDP floating pauses and the pane shows a card with chat, settings and come-back buttons. The spot is `desktopPosition`, and the display `desktopDisplay`.

**An Antigravity update could break any of this.** Nothing else in the app depends on it, so the failure mode is that she stops appearing or stops reacting. Tested on Windows. Against Antigravity 2.33.0, the pane page was served outside the app with live data from the running app's language server, and the floating path was run against a stand-in page in Edge with a debugging port. Her pane has not yet been checked inside the app itself. The macOS and Linux paths are implemented but have not been tried on a real machine.

### Status panel figures

Hovering shows quota, then the conversation in view. The host gives each conversation its own side pane, keeps them alive while you switch tabs, and tells a pane its conversation only once, when it loads (`window.sidecar.conversationId`; there is no change event). So each pane reports its conversation whenever it comes into view or is used, and when it leaves, using an `IntersectionObserver`; the panel follows the pane shown last. With no Hagemi pane in view, it takes the conversation you last opened or typed in (`lastUserViewTime`, `lastUserInputTime`), so an agent working in another tab does not take it over. After a compaction, until the next reply, the context is estimated (the fixed prompt and tools, the summary, and the steps since) and shown with a `~`. Its figures come from `GetCascadeTrajectoryGeneratorMetadata`, one entry per model call. Each entry repeats the whole system prompt, so `lib/stats.mjs` never reads the record from the start: it finds the end by asking past the step count (an empty answer costs about a millisecond), then fetches only new entries with `generatorMetadataOffset`, and only after the step count moves. It keeps a few numbers from the last 12 calls.

- **Context:** `estimatedTokensUsed` over `maxContextTokens` of the latest call. The meter warms from violet to orange at 75% and red at 90%.
- **tok/s:** all output tokens over streaming time, across the last 8 calls that streamed for at least a second. Thinking streams in the same window, so it counts. A reply that is only a tool call arrives in one burst and would read as thousands of tokens a second, so those are left out.
- **1st token:** median `timeToFirstToken` of the last 8 calls, since a single slow start is common.
- **steps:** steps since your last message in that conversation.

The agents row adds how long the longest turn has run, once it passes a minute. The "big context" reaction now counts cached input too: a step's `inputTokens` is only the part the cache missed.

### Chat

`lib/chat.mjs` keeps the last 20 messages in memory and sends them to `GetModelResponse` as one `prompt`, the shape her comments already use, after a system part with her persona and a few live facts (time, agents, quota, and the chat title unless _What she can see_ is minimal). A server may drop request fields it does not know without an error, so a screenshot is sent inline (`media`) only to a model that first named the colour of a small red test square; that probe runs once per model per run, and its result is logged. Otherwise the look goes to `agy -p` in plan mode, with the image in a temporary folder. Models are tried in order (`lib/fallback.mjs`, shared with her comments): the user's `ai.models` list, then, unless `ai.fallbackToOthers` is off, other Gemini models with quota left. Comments and chat share one cooldown map. A 429 rests a model for 10 minutes, a 5xx or timeout for 2, a 404 for 6 hours; 400, 401 and 403 fail at once. When every model is resting, the one that wakes soonest is tried anyway. Screenshots come from Electron's `desktopCapturer` on the desktop (her window fades out first) or `Page.captureScreenshot` over the app window; the pane cannot take one. The sidecar ignores the conversation `agy` creates while it looks, by its id and by anything new until one poll after the look.

### Compaction

`/compact` in a user message, or a checkpoint step, makes her squish up (`REACTIONS.compact`, urgent). Each turn reacts once. A conversation that compacts and goes idle between two polls is caught by a quick read of its newest steps, and a turn that only compacted skips the finished-turn reaction.

### Remote Control

The current plugin renders in the desktop app only. Remote Control is a separate web client, so it does not inherit DOM changes made in the desktop window. The sidecar keeps running on the host, so she is caught up when you return to that window.

Web support is technically feasible, but it needs a browser companion rather than just a setting in this plugin. Checked against the installed Antigravity **2.29.0** frontend on **2026-11-09**:

- `RendererBridge.targets()` reads the desktop profile's `DevToolsActivePort`, and `isAppWindow()` accepts only app pages on loopback. That debugger cannot inject into a browser on another device. Removing the loopback check would not give it access to that browser.
- The frontend's Remote Control feature configuration sets `isRemoteControl: { feature: true }` and `extensibility: { feature: null }`. Its sidecar UI uses that extensibility feature, so the native plugin UI route is disabled there.
- The renderer itself uses browser APIs: WebGL, canvas and a shadow root. `npm run preview` already runs it in a normal browser without Electron or the desktop app, and the hover-delay verification used that path successfully.
- The frontend contains a `retrieveUserQuotaSummary` client binding. This is evidence of a possible data source for a companion, not confirmation that every API used by this sidecar is available over Remote Control.

A practical implementation would install an extension or userscript in the browser viewing Remote Control, bundle the existing renderer and art, store settings in the browser, and replace the `__hagemiCall` CDP binding with a browser adapter. [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) can add UI to matching pages in an isolated world, which fits the existing renderer. Live quota and activity would need to use the web client's authenticated transport, with its RPC availability verified first; the browser cannot read the host's transcript files directly. AI comment limits would also need coordination with the host to avoid spending the budget twice.

No browser companion is implemented here, and a signed-in Remote Control session has not been tested end to end. The restriction is in the current integration, not in drawing Hagemi in a browser. See Google's [Remote Control](https://antigravity.google/docs/remote-control) and [sidecar](https://antigravity.google/docs/sidecars) documentation for the supported host/client model.

## Development

Needs Node 22 or later. There are no runtime dependencies and no build step.

To install your checkout into the app, changes included, and to remove it again:

```bash
npm run install:local
```

```bash
npm run uninstall:local
```

```bash
npm test
```

```bash
npm run preview
```

`preview` opens a rehearsal stage at http://127.0.0.1:7891 with a button for every state, gesture and line, so you do not need Antigravity. Its **Chat** and **Desktop** groups fake replies, errors and every setup state without calling a model or downloading anything. `npm run dev` runs the sidecar against a running app without installing anything, with verbose logs, and serves her side pane page at http://127.0.0.1:7892 so you can open it in any browser.

To try the desktop window in dev mode, set Electron up in the dev data folder once (about 110 MB, git-ignored), then run `npm run dev`:

```bash
node scripts/setup-desktop.mjs --dir .dev-data/desktop-runtime
```

`HAGEMI_ELECTRON` may point at any other `electron` executable, and `npm install` inside `desktop/` works too. `npm run install:local` never copies `desktop/node_modules`.

The README animations and screenshots are recorded from that stage, never from the real app, so only made-up data is on screen. Rerun them after changing art or lines. This needs Edge or Chrome, and Python with Pillow:

```bash
npm run media
npm run media -- --lang zhs
npm run media -- --lang zhs touch stills
```

English goes to `docs/media/`, Chinese to `docs/media/zhs/`. Name scenes to redo only those: hello, reactions, work, subagents, quota, touch, drag, dock, language and stills.

After changing poses or landmarks (`tools/landmarks.json`), regenerate the rig data. This needs Python with Pillow and numpy:

```bash
npm run build:rig
```

That resets the layers under the tail, so paint them again afterwards. This also needs `opencv-python-headless`, `onnxruntime` and the model file, which is not in this repo:

```bash
npm run build:under -- --model path/to/lama_fp32.onnx
```

It finishes by proving that with the tail at rest every layer composites back to the original pose. Run that check alone with `npm run build:under -- --check`.

To repaint those layers with a larger model, `tools/colab_inpaint.ipynb` runs [Animagine XL 4.0](https://huggingface.co/cagliostrolab/animagine-xl-4.0) on a Colab GPU, starting from the LaMa result. This step is optional. The shipped art uses it on 37 poses:

```bash
npm run build:under -- --export crops.zip
```

Upload `crops.zip` to the notebook and bring back the zip it downloads. `--import` rewrites only the layers under the tail and repeats the same check:

```bash
npm run build:under -- --import results.zip --variant s050_a
```

## Source updates

Updates come from GitHub Releases of `KCFindstr/hagemi-pet-agy`. The updater asks for the latest release (drafts and pre-releases never count), resolves its tag to a commit, and compares that with the installed commit, so a copy that is already newer than the release is current. Before the first release there is nothing to offer. Checks run after 15 seconds and every 6 hours when `autoCheckUpdates` is enabled, and manual checks work with it off. GitHub receives only public repository, release and commit requests, without app credentials or chat data.

**To ship an update, publish a GitHub Release** whose tag (for example `v0.1.2`) points at a commit on `main`. Bump `plugin.json` first, since the tag is what the card shows and `plugin.json` is what she reports afterwards.

A background check installs a new release by itself when `autoInstallUpdates` is on (the default); otherwise, and for checks you start, the card offers a ✨ button. After installing she restarts and says which version she updated to. Only the installed checkout at `<geminiDir>/config/plugins/hagemi-pet-agy` can update itself; copied installs and development checkouts show guidance. The updater requires Git on PATH, compares paths case-insensitively on Windows, unshallows a shallow clone only when the release commit is not already known, treats a commit GitHub no longer has as diverged, refuses tracked or untracked local changes and divergent history, fetches the exact offered SHA from a fixed upstream URL, then uses `git merge --ff-only`. It rechecks local changes and ancestry after fetching. It never runs `reset --hard`, deletes the plugin, or touches the separate settings/budget directory. After success, the sidecar exits cleanly and `restart_policy: always` reloads its modules and renderer. This uses the existing sidecar restart mechanism rather than an undocumented plugin-update RPC.

`npm run preview` includes simulated **Updates** states and check/install buttons; they never update files. `test/updater.test.mjs` uses temporary Git repositories to verify real fast-forwards, concurrent requests, preservation of local work, failure handling and restart requests.

## AI comment limits

A model call has to pass every check below. Small moments stay scripted and free.

| Limit | Default | Setting |
| --- | --- | --- |
| Models, tried in order | `Gemini 4 Hydrogen (Low)`, then other Gemini models | ordered list; extras can be turned off |
| Which moments | finished turns, failures, subagents, quota changes, late nights and more, scaled by chattiness | chattiness |
| Minimum gap between calls | 2 minutes | yes |
| Calls per hour / per day | 30 / 300 | yes |
| Estimated tokens per day, including prompts and replies | 200,000 | yes |
| Skip a model whose quota is low | below 10% | yes |
| Excerpts sent with each call | up to about 200 user characters and 1,000 agent characters, scrubbed first | context level |
| Only when you are looking | window focused and visible | yes |
| The same situation twice | never within 6 hours | |
| After a failure | backs off for 2 to 60 minutes, then uses a scripted line | |

Calls go through Antigravity's own local language server with your signed-in account, so there is no API key, and they count toward your normal quota. Token counts are estimates, because the endpoint does not report usage. Comments made by AI are marked with ✦, and today's tally is in the settings panel.

Settings are saved to `~/.gemini/antigravity/sidecar_data/hagemi-pet-agy/pet/data/settings.json`.

`quotaHoverDelayMs` controls the quota overlay's hover delay, from 0 to 10,000 milliseconds (default 650). Zero opens it immediately; leaving her or beginning a drag cancels a pending opening. The overlay stays closed while her menu or settings panel is open.
