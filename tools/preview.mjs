#!/usr/bin/env node
// A rehearsal stage: runs the pet in any browser with buttons for every state and reaction.
// No Antigravity needed. Usage: npm run preview, then open http://127.0.0.1:7891
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { rendererSource, readArt } from '../sidecars/pet/lib/renderer-source.mjs';
import { LINES, UI, pickLine } from '../sidecars/pet/lib/lines.mjs';
import { quotaRows } from '../sidecars/pet/lib/quota.mjs';
import { outfitFor } from '../sidecars/pet/lib/director.mjs';
import { DEFAULTS } from '../sidecars/pet/lib/settings.mjs';
import { agentsValue, sessionRows } from '../sidecars/pet/lib/stats.mjs';

const PORT = Number(process.env.HAGEMI_PREVIEW_PORT || 7891);
const VERSION = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')).version;

// Made-up status rows, built the way the sidecar builds them so the panel reads the same in each language.
const NOW = Date.now(), HOUR = 3600000;
const HUD = Object.fromEntries(Object.entries(UI).map(([lang, strings]) => [lang, [
  ...quotaRows([{ group: 'Gemini models', window: '5h', remaining: 0.82, resetAt: NOW + 3.2 * HOUR }, { group: 'Gemini models', window: 'weekly', remaining: 0.6, resetAt: NOW + 76 * HOUR }], strings, lang, NOW),
  ...sessionRows({ model: 'Gemini 4 Neon (Medium)', contextUsed: 239050, contextMax: 512000, speed: 253, ttft: 2.9 }, { turnSteps: 12 }, strings, lang),
  { kind: 'rule' },
  { label: strings.hud_agents, value: agentsValue({ running: 1, subagents: 0, longestRunMs: 4 * 60000 }, strings, lang) },
  { label: strings.hud_comments, value: `3/${DEFAULTS.ai.maxPerDay} · ~1640` },
]]));

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hagemi rehearsal</title>
<style>
:root { color-scheme: light dark; --bg: #f5f3ff; --fg: #2a1b3d; --panel: #fff; --line: #ddd6fe; }
:root[data-theme="dark"] { --bg: #16131f; --fg: #ece8f7; --panel: #221c33; --line: #3b3259; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 13px/1.4 "Segoe UI", system-ui, sans-serif; height: 100vh; }
#panel { position: fixed; left: 12px; top: 12px; width: 372px; max-height: calc(100vh - 24px); overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
h2 { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; opacity: .65; margin: 10px 0 5px; }
button { font: inherit; padding: 3px 8px; margin: 2px; border-radius: 7px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
button:hover { background: #a78bfa33; }
</style></head><body>
<div id="panel"><b>Hagemi rehearsal stage</b><div id="groups"></div></div>
<script>
window.__hagemiCall = json => {
  const m = JSON.parse(json);
  if (m.type === 'art') { fetch('/art?name=' + encodeURIComponent(m.name)).then(r => r.text()).then(data => window.__hagemiPet ? window.__hagemiPet.receive({ t: 'art', name: m.name, data }) : queue.push({ t: 'art', name: m.name, data })); return; }
  // Rehearsal only: these messages never touch Git or the installed plugin.
  if (m.type === 'update_check') { demoUpdate('checking'); setTimeout(() => demoUpdate('available'), 700); return; }
  if (m.type === 'update_install') { demoUpdate('installing'); setTimeout(() => demoUpdate('installed'), 1200); return; }
  if (m.type === 'panelOpened') { window.__hagemiPet?.receive({ t: 'update', update: { ...updateDemo } }); window.__hagemiPet?.receive({ t: 'desktop', desktop: { ...deskDemo } }); return; }
  if (m.type === 'query_balance') { window.__hagemiPet?.receive({ t: 'balance_report', rows: [{ kind: 'head', label: 'Gemini models' }, { label: '5h', level: 0.82, value: '82% (demo)' }, { label: 'Weekly', level: 0.60, value: '60% (demo)' }, { kind: 'head', label: 'API balance' }, { label: 'API (demo)', value: '$12.34' }], updatedAt: Date.now() }); return; }
  if (m.type === 'chat_send') { chatSend(m); return; }
  if (m.type === 'chat_clear') { chatDemo.messages = []; pushChat(); return; }
  if (m.type === 'chat_model') { demoModels = [m.model, ...demoModels.filter(name => name !== m.model)]; chatDemo.model = m.model; window.__hagemiPet?.receive({ t: 'settings', settings: { ai: { ...defaults.ai, models: demoModels } } }); pushChat(); return; }
  if (m.type === 'settings' && m.patch) {
    Object.assign(demoSettings, m.patch);
    if (m.patch.ai?.models) { demoModels = m.patch.ai.models; chatDemo.model = demoModels[0]; pushChat(); }
    const activeLang = demoSettings.language === 'auto' ? lang() : demoSettings.language;
    window.__hagemiPet?.receive({ t: 'settings', settings: { ...demoSettings }, ui: UI[activeLang] || UI.en });
    push();
    return;
  }
  if (m.type === 'desktop') { deskAction(m.action); return; }
  console.log('[pet]', m);
  if (m.type === 'ready') boot();
};
const queue = [];
const defaults = ${JSON.stringify(DEFAULTS)};
const demoSettings = { ...defaults, position: { x: 0.68, y: 0.56 } };
const wearing = () => demoSettings.outfit === 'auto' ? '${outfitFor('auto', new Date())}' : demoSettings.outfit;
const UI = ${JSON.stringify(UI)};
const SCRIPT = ${JSON.stringify(LINES)};
const HUD = ${JSON.stringify(HUD)};
const updateDemo = { phase: 'idle', currentVersion: ${JSON.stringify(VERSION)}, currentSha: '0'.repeat(40), latestSha: '1'.repeat(40), canInstall: true, reason: '' };
function demoUpdate(phase) {
  Object.assign(updateDemo, { phase, currentSha: '0'.repeat(40), canInstall: true, reason: '' });
  if (phase === 'local changes' || phase === 'development') Object.assign(updateDemo, { phase: 'available', canInstall: false, reason: phase === 'local changes' ? 'local_changes' : 'checkout' });
  if (phase === 'error') updateDemo.reason = 'network';
  if (phase === 'manual') Object.assign(updateDemo, { canInstall: false, reason: 'no_git', currentSha: '' });
  window.__hagemiPet?.receive({ t: 'update', update: { ...updateDemo } });
}
// Rehearsal chat: made-up replies after a short think, never a real model.
const MODELS = ['Gemini 4 Hydrogen (Low)', 'Gemini 4 Neon (Medium)', 'Gemini 4 Carbon (High)'];
const chatDemo = { messages: [], busy: false, model: MODELS[0] };
let demoModels = [MODELS[0]];
const replies = {
  en: [['smug', 'Your quota is looking plump, big cat. Plenty of fish left for today, nya.'], ['happy', 'You are doing great! One more push and that bug is mine to pounce on.'], ['curious', 'Ooh, lots of code on that screen. Is that a test I spy failing in the corner?']],
  zhs: [['smug', '大号猫猫的额度还很充足哦，今天的小鱼干管够喵~'], ['happy', '你超棒的！再加把劲，那个 Bug 就交给本喵扑倒！'], ['curious', '哇，屏幕上好多代码，角落里那个是不是挂掉的测试呀？']],
};
let chatId = 0, chatTurn = 0, chatFail = '';
const pushChat = () => window.__hagemiPet?.receive({ t: 'chat', chat: JSON.parse(JSON.stringify(chatDemo)) });
function chatSend(m) {
  chatDemo.messages.push({ id: ++chatId, at: Date.now(), role: 'user', text: m.text || '', look: !!m.look });
  chatDemo.busy = true;
  pushChat();
  setTimeout(() => {
    chatDemo.busy = false;
    if (chatFail) chatDemo.messages.push({ id: ++chatId, at: Date.now(), role: 'error', key: chatFail });
    else {
      const [mood, text] = (replies[lang()] || replies.en)[m.look ? 2 : chatTurn++ % 2];
      chatDemo.messages.push({ id: ++chatId, at: Date.now(), role: 'model', text, mood, model: chatDemo.model });
    }
    chatFail = '';
    pushChat();
  }, 1600);
}
// Rehearsal floating window: walks through its states without downloading anything.
const deskDemo = { supported: true, installed: false, enabled: true, running: false, connected: false, installing: false, progress: null, error: null, setupCommand: 'node "C:/Users/you/.gemini/antigravity/plugins/hagemi-pet/scripts/setup-desktop.mjs" --dir "C:/Users/you/.gemini/hagemi-pet/desktop-runtime"' };
const pushDesk = () => window.__hagemiPet?.receive({ t: 'desktop', desktop: { ...deskDemo } });
function deskState(name) {
  Object.assign(deskDemo, { supported: name !== 'unsupported', installed: !['unsupported', 'not installed', 'setup failed', 'downloading'].includes(name), enabled: name !== 'paused', running: ['running', 'starting'].includes(name), connected: name === 'running', installing: name === 'downloading', error: name === 'setup failed' ? 'setup_failed' : name === 'crashed' ? 'crashed' : null, progress: name === 'downloading' ? { phase: 'download', received: 42, total: 100 } : null });
  pushDesk();
}
function deskAction(action) {
  if (action === 'setup') {
    let received = 0;
    deskState('downloading');
    const step = setInterval(() => {
      received += 9;
      if (received < 100) { deskDemo.progress = { phase: 'download', received, total: 100 }; pushDesk(); return; }
      clearInterval(step);
      deskDemo.progress = { phase: 'unpack' };
      pushDesk();
      setTimeout(() => deskState('running'), 700);
    }, 160);
  }
  if (action === 'resume') { deskState('starting'); setTimeout(() => deskState('running'), 900); }
  if (action === 'pause') deskState('paused');
}
const lang = () => new URLSearchParams(location.search).get('lang') || 'en';
const facts = { state: 'idle', quota: 'ok', stashLevel: 0.82, stashLabel: '82%', subagents: 0, hud: HUD[lang()] || HUD.en };
const push = () => window.__hagemiPet && window.__hagemiPet.receive({ t: 'facts', ...facts, outfit: wearing() });
function boot() {
  const wait = setInterval(() => { if (window.__hagemiPet) { clearInterval(wait); for (const item of queue.splice(0)) window.__hagemiPet.receive(item); demoSettings.size = new URLSearchParams(location.search).get('size') || 'l'; window.__hagemiPet.receive({ t: 'hello', settings: { ...demoSettings }, ui: UI[lang()], outfit: wearing() }); window.__hagemiPet.receive({ t: 'models', models: MODELS, usage: { calls: 3, tokens: 1640 } }); push(); pushChat(); pushDesk(); } }, 30);
}
const groups = {
  'States': ${JSON.stringify(['idle', 'listening', 'thinking', 'deepthink', 'reading', 'writing', 'running', 'searching', 'drawing', 'delegating', 'compacting', 'asking', 'busy', 'swamped', 'tired', 'exhausted', 'resetSoon', 'sleeping', 'dizzy', 'petted', 'coaxed', 'annoyed', 'puffed', 'redhot', 'sulk', 'forgiven', 'happy', 'proud', 'oops', 'surprised', 'hum', 'float', 'stretch', 'yawn', 'gift', 'bye'])},
  'Gestures': ${JSON.stringify(['hop', 'bounce', 'spin', 'shiver', 'nod', 'shake', 'tailSwish', 'lookAround', 'gasp', 'recoil', 'squish', 'drift', 'flop', 'earFlick'])},
  'Bursts': ${JSON.stringify(['confetti', 'sparkles', 'hearts', 'sweat', 'steam', 'fish', 'notes', 'dust'])},
  'Quota': ['ok', 'half', 'low', 'critical', 'empty'],
  'Subagents': [0, 1, 2, 3, 5],
  'Speech': ['en', 'zhs', 'ai'],
  'Moments': Object.keys(SCRIPT.en),
  'Theme': ['light', 'dark'],
  'Updates': ['idle', 'checking', 'available', 'current', 'installing', 'installed', 'error', 'local changes', 'development', 'manual'],
  'Chat': ['open', 'reply', 'switched model', 'next fails', 'error', 'clear'],
  'Desktop': ['unsupported', 'not installed', 'downloading', 'setup failed', 'starting', 'running', 'paused', 'crashed'],
};
const lines = { en: 'Four tools in one breath? Fine, I will allow it. Extremely efficient, nya.', zhs: '一口气跑四个工具？行吧，本喵极其极其满意喵~' };
const groupsEl = document.getElementById('groups');
for (const [name, items] of Object.entries(groups)) {
  const h = document.createElement('h2'); h.textContent = name; groupsEl.append(h);
  for (const item of items) {
    const b = document.createElement('button'); b.textContent = item; b.dataset.group = name; b.dataset.item = item;
    b.onclick = () => run(name, item); groupsEl.append(b);
  }
}
function run(name, item) {
  const pet = window.__hagemiPet;
  if (name === 'States') { facts.state = item; push(); }
  if (name === 'Gestures') pet.receive({ t: 'react', gesture: item });
  if (name === 'Bursts') pet.receive({ t: 'react', burst: item });
  if (name === 'Quota') { facts.quota = item; facts.stashLevel = { ok: 0.82, half: 0.5, low: 0.2, critical: 0.06, empty: 0 }[item]; facts.quota = item === 'half' ? 'ok' : item === 'empty' ? 'critical' : item; facts.stashLabel = Math.round(facts.stashLevel * 100) + '%'; push(); }
  if (name === 'Subagents') { facts.subagents = item; push(); }
  if (name === 'Speech') pet.receive({ t: 'say', text: lines[item === 'ai' ? 'en' : item], ai: item === 'ai', mood: 'smug' });
  if (name === 'Moments') { const entry = SCRIPT[lang()][item]; pet.receive({ t: 'say', text: entry.lines[0], mood: entry.mood, force: true }); }
  if (name === 'Theme') document.documentElement.dataset.theme = item;
  if (name === 'Updates') demoUpdate(item);
  if (name === 'Chat') {
    if (item === 'open') pet.openChat();
    if (item === 'reply') { pet.openChat(); chatSend({ text: lang() === 'zhs' ? '哈基米在吗？' : 'Are you there, Hagemi?' }); }
    if (item === 'switched model') { const from = chatDemo.model; chatDemo.model = MODELS[(MODELS.indexOf(from) + 1) % MODELS.length]; chatDemo.messages.push({ id: ++chatId, at: Date.now(), role: 'model', text: lang() === 'zhs' ? '换本喵来回答！' : 'My turn to answer!', mood: 'happy', model: chatDemo.model, switchedFrom: from }); pushChat(); }
    if (item === 'next fails') chatFail = 'chat_error_all';
    if (item === 'error') { chatDemo.messages.push({ id: ++chatId, at: Date.now(), role: 'error', key: 'chat_error_capture' }); pushChat(); }
    if (item === 'clear') { chatDemo.messages = []; pushChat(); }
  }
  if (name === 'Desktop') deskState(item);
}
window.__rehearse = run;
const initial = new URLSearchParams(location.search).get('theme');
if (initial) document.documentElement.dataset.theme = initial;
</script>
<script src="/pet.js"></script>
</body></html>`;

createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/art') {
    const data = readArt(url.searchParams.get('name'));
    response.writeHead(data ? 200 : 404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    response.end(data || '');
    return;
  }
  if (url.pathname === '/pet.js') {
    // Re-read on every load so edits show up with a refresh.
    const { source } = rendererSource({ standalone: true });
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(source);
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(page);
}).listen(PORT, '127.0.0.1', () => console.log(`Hagemi rehearsal stage: http://127.0.0.1:${PORT}`));
