# Changelog

## 0.2.8

- Fixed: on Antigravity 2.41.1, she stayed in the side pane instead of floating over the app window when Antigravity was started with `--remote-debugging-port`. Her desktop window was not affected.
- Contributed by HelloWorldGitHub114 in [#14](https://github.com/KCFindstr/hagemi-pet-agy/pull/14): the fix.

## 0.2.7

- A festive winter outfit, with its own poses, blinks and tail. She puts it on by herself from December 20 to February 20. Choose **Auto**, **Everyday** or **Festive winter** at any time under **Settings → Pet → Outfit**; once you pick one, she keeps it on. Her festival costumes still appear on their days.
- Fixed: on Windows, hovering or clicking her while she floated over a browser could turn the web page white.
- Fixed: two of her could appear for a moment when Antigravity started.
- Contributed by Baizhi-Angelica in [#9](https://github.com/KCFindstr/hagemi-pet-agy/pull/9): the winter outfit.
- Contributed by nthtre in [#11](https://github.com/KCFindstr/hagemi-pet-agy/pull/11): both fixes.

## 0.2.6

- Resize her and her speech bubbles with sliders in the right-click menu or **Settings → Pet**, or hold Ctrl and scroll over her.
- New **Check quota & balance…** in the right-click menu. It can also show the balance of a third-party API (DeepSeek, OpenAI-compatible relays, or any JSON endpoint), set up under **Settings → AI**. The key stays in her settings file and is never sent to her pages.
- The chat has a **Remarks** tab with her recent AI comments and what she saw when she made them. Reply to any of them, or use the 💬 button on an AI bubble, to keep talking about it.
- Her comments know more of the conversation: recent turns and tools, within a small token budget. She also checks in during long turns, and Chattiness now changes how often she comments.
- The time between AI comments is set in seconds, down to 10.
- The status panel follows the conversation tab you are looking at, and estimates the context after a compaction (shown with a ~) until the next reply.
- Changing the app language updates open menus and side panes at once.
- Contributed by celeste9919 in [#2](https://github.com/KCFindstr/hagemi-pet-agy/pull/2): size sliders and the quota & balance panel.
- Fixed: a scripted line could pop up right before an AI comment that was still loading.
- Fixed: the status panel re-read the conversation's last steps every few seconds while an agent worked.

## 0.2.5

- Her AI models are now a list under **Settings → AI**, tried in order for both her comments and the chat. Drag to reorder (or Alt+↑/↓). When one is out of quota (it rests 10 minutes), overloaded (2 minutes) or unavailable (6 hours), the next one answers with the whole conversation; a sign-in or request error stops at once. After your list she tries other Gemini models with quota left, unless you turn that off. Your previously chosen model becomes the first entry.
- Click the model name in the chat header to switch models at once. The chosen model moves to the top of your list.
- Fixed: changing the model in settings did not update the chat header, and a failing model quietly fell back to Gemini 4 Hydrogen, so it looked as if the setting was ignored. The side pane and the desktop window now also pick up each other's model changes right away.
- Her comments no longer stop when only the first model's quota is low; they move on to the next model in the list.

## 0.2.4

- Her face in the chat header is framed better, with more of her ears and hair in view.
- **Hide for 1 hour** in her menu now has a 💤 icon.

## 0.2.3

- Fixed: after hiding her from the tray or with **Ctrl+Alt+H** and bringing her back on Windows, left clicks on her stopped working, and once one got through her window could block clicks to every other app.
- While she hides with **Hide for 1 hour**, the tray offers **Show Hagemi**, and the tray, its menu or **Ctrl+Alt+H** bring her back at once. She also comes back right when the hour is up, not at her next update.
- Fixed: the side pane turned light after she came back from the desktop, an update or a graphics reset, instead of following Antigravity's theme.

## 0.2.2

- Update checks now work behind a proxy or accelerator whose root certificate is only in the Windows certificate store, instead of always reporting that GitHub could not be reached. (Needs Node 22.19+ or 24.5+; older runtimes behave as before.)
- She now follows your agents' tool use, messages and compactions through Antigravity's language server instead of reading its transcript files. Steps that are still running are no longer half-read, and nothing depends on how those files are laid out.
- While compacting, she keeps her squished pose when she speaks, instead of switching to the face that goes with what she says.
- Development: `npm run dev` finds the language server again on Antigravity 2.38 and later, which no longer puts its token on the command line.

## 0.2.1

- Her settings are now in four tabs (Pet, AI, Desktop, About) instead of one long list, with a dot on About when an update is ready. It remembers the tab you left it on, and the arrow keys move between tabs.

## 0.2.0

- She can float on your desktop, over every app, in her own transparent window. Choose **Float on the desktop** from her menu or settings; a one-time download (about 110 MB) goes into her data folder, never into the plugin. The side pane shows a little card while she is out, and **Ctrl+Alt+H** (⌃⌥H on macOS) shows or hides her. Clicks pass through everywhere except on her.
- Chat with her: **Chat with Hagemi…** in her menu opens a chat window that remembers the last 20 messages. It uses your Antigravity models and switches by itself when one runs out or is overloaded, telling you which one answered. **📷 Look at screen** lets her see your screen on the desktop or over the app window.
- Fixed: compacting a conversation, by `/compact` or automatically, often showed no reaction, or a finished-turn reaction instead. She now squishes up for it every time, even when it starts and ends between two checks.
- Fixed: clicks on her did nothing where a plugin's own panel lay underneath. She now catches clicks along her exact outline.
- The right-click menu is tidier: chat first, language and size as one-tap pills, and icons for every item.
- Fixed: updating failed on shallow Git clones, and on Windows when the plugin path's letter case differed. A copy whose commit GitHub no longer knows is now reported as diverged instead of failing.
- AI comments now default to Gemini 4 Hydrogen (Low), since Gemini 3.8 Flash is gone. Anyone still on the old default moves over by themselves; a model you picked yourself stays.
- Fixed: the "updated to vX" greeting could be lost if she restarted before saying it, and **Check for updates** in the menu did nothing after a failed check.
- Fixed: she vanished in Antigravity 2.33, which stopped opening the debugging port she used to get into the window. She now lives in a side pane: choose **Extensions → Hagemi** from the ⋯ menu. Start Antigravity with `--remote-debugging-port=0` and she floats over the whole window again by herself; the README explains the risk. Copies installed before this fix need one reinstall.
- Her status panel now also covers the chat you are in: how full its context is, tokens per second, time to first token and steps this turn. The agents row says how long they have been running. It stays compact: a heading, one meter and a row of three figures.
- She keeps herself up to date from GitHub Releases. New releases install in the background, and she tells you which version she is after restarting. Turn off **Install new releases by myself** to choose when; the bilingual 🐾 Check for updates card and right-click shortcut still work.
- Updates fast-forward a clean GitHub-installed copy and restart Hagemi, preserving settings and AI usage. Local edits, custom commits and development copies are protected.
- Fixed: the reaction to a huge context almost never played, because it ignored cached input.
- Her settings panel and menu fit in narrow panes.
- Fixed: she looked blurry, most of all at 100% display scale. Her line art is now 30–50% crisper, and she stays sharp after the app moves to a screen with a different scale.

## 0.1.1

- Fixed: she vanished about 90 seconds after the app left its home page, such as opening a conversation or Customizations.
- Fixed: swishing her tail no longer distorts the hair next to it. The tail is now cut into its own layer in 48 of 55 poses; in the other 7 it holds still.
- The hair behind her tail is now painted in, so a swinging tail no longer reveals a bite out of her silhouette. With the tail at rest the image is unchanged.
- The art behind her tail is sharper, refined with an anime model on most poses, and her gems keep their outlines when the tail moves.
- Fixed: white patches in the gap between her tail and hair, visible on dark themes.
- Fixed: AI comments paused when the model selected for your agent ran out, even though the comment model still had quota.
- Docked at a window edge, she now peeks out only when the cursor is over her, not from far away.
- The README is shorter and skips the technical details, which moved to docs/DEVELOPMENT.md.
- Install with the Antigravity CLI: `agy plugin install`. Node.js is no longer needed.
- Fixed: uninstalling her while she ran left her half removed. She now leaves as soon as her files are gone, so a second try finishes. Disabling her first avoids it.
- Fixed: the status panel could pop up while you dragged her or behind the right-click menu.
- The README now shows her in action, with recordings of each feature. The Chinese README has its own recordings in Chinese.
- The status panel says "1 running" instead of "1 + 0 subagents" when no subagents are out.
- The status panel now names the model group its quota rows belong to.
- Fixed: her tail shook violently after dragging and state changes, and worse the longer she ran. It also no longer twitches while she talks.
- Chinese text now uses full-width punctuation throughout, including AI comments.
- She always calls you big cat (大号猫猫) now, and her lines no longer use em dashes.
- Settings now show credits and licenses, including CrossPet.
- Quota is now 小鱼干 (dried fish) instead of honey, with a new dish illustration where the pile is the meter.
- Much more generous AI defaults: every 2 minutes, 30 an hour, 300 a day, about 200,000 tokens a day, pausing below 10% quota. More moments get real comments.
- AI excerpts now allow up to about 200 characters from your last message and 1,000 from the agent's, after scrubbing.
- Settings files now store only what you changed, so future default improvements reach you. Limits you never touched move to the new defaults.

## 0.1.0

First release.

- A chibi Gemini catgirl in the Antigravity app window, using 55 painted poses on a mesh rig with spring physics.
- Reacts to agent turns, tool activity, subagents, waiting on the user, parallel sessions, context size and failures.
- Reacts to quota level, upcoming resets and refills, the time of day, festivals and the selected model.
- Drag, throw, shake, poke, pet and dock at window edges.
- English and Simplified Chinese.
- Scripted lines for free, with model comments behind configurable budgets. Defaults to Gemini 3.8 Flash (Low).
