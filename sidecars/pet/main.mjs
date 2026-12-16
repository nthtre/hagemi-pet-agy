// Sidecar entry point: watches Antigravity, decides how she feels, and tells the pet.
import { trustSystemCerts } from './lib/system-ca.mjs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain, Budget, ModelResolver, selectRecentTurns } from './lib/brain.mjs';
import { RendererBridge } from './lib/cdp.mjs';
import { fetchThirdPartyBalance } from './lib/balance.mjs';
import { Chat } from './lib/chat.mjs';
import { callCustomApi, redactSecrets, validateCustomApiConfig } from './lib/custom-api.mjs';
import { promote } from './lib/fallback.mjs';
import { DESKTOP_SCRIPT, DesktopPet } from './lib/desktop-pet.mjs';
import { ambientTriggers, chooseState, classifyTurnEnd, festival, isLate, modelFamily, outfitFor, progressCadence, REACTIONS, timeOfDay } from './lib/director.mjs';
import { fill, resolveLanguage, UI } from './lib/lines.mjs';
import { LanguageServer } from './lib/ls-client.mjs';
import { Monitor } from './lib/monitor.mjs';
import { elsewhereMessage, PanelServer, panelPage } from './lib/panel.mjs';
import { hagemiPaths } from './lib/paths.mjs';
import { buildPrompt, parseReply, scrub } from './lib/persona.mjs';
import { formatBalanceError, formatBalanceSpeech, formatDuration, isResetSoon, levelForModel, parseQuota, quotaEvents, quotaRows, summarize } from './lib/quota.mjs';
import { RemarkLog } from './lib/remarks.mjs';
import { readArt, rendererSource } from './lib/renderer-source.mjs';
import { SettingsStore } from './lib/settings.mjs';
import { agentsValue, SessionStats, sessionRows } from './lib/stats.mjs';
import { Updater, UPDATE_INTERVAL_MS } from './lib/updater.mjs';

const MINUTE = 60000;
const log = message => console.log(`[hagemi] ${message}`);
if (trustSystemCerts()) log('using the system certificate store');

const { geminiDir, appDataDir, dataDir, desktopRuntimeDir } = hagemiPaths();

// The host starts sidecars inside the plugin folder, and on Windows the current directory of a
// running process cannot be removed. Move out so the plugin can be updated or uninstalled.
try { mkdirSync(dataDir, { recursive: true }); process.chdir(dataDir); } catch { /* Stays put; only updates are affected. */ }

const settings = new SettingsStore(join(dataDir, 'settings.json'));
const budget = new Budget(join(dataDir, 'budget.json'));
const remarks = new RemarkLog(join(dataDir, 'remarks.json'));
const ls = new LanguageServer();
const models = new ModelResolver(ls);
const stats = new SessionStats({ ls, checkCompaction: true });
// Models resting after a failure, shared so a model that just failed a chat is not asked for a comment.
const cooldowns = new Map();

let appLanguage = 'en';
let facts = { running: 0, subagents: 0, category: null, idleMs: 0, quietMs: 0, connected: false };
let quota = { level: null, mood: 'ok', buckets: [], resetInMs: null };
let allBuckets = [];
let thirdPartyBalance = null;
let lastBalancePollAt = 0;
let balanceRequest = 0;
let balanceInFlight = null;
let presence = { visible: true, focused: true, idleMs: 0 };
let selectedModel = null;
let chatStats = null, floatingWindows = 0;
let activeSince = null, lastToolAt = 0, compactingUntil = 0;
let lastFactsJson = '', lastLoggedState = null, lastState = null;

const language = () => resolveLanguage(settings.value.language, appLanguage);
const ui = () => UI[language()];
// Never send plaintext API keys back to renderer pages (CDP, desktop, or side pane).
const publicSettings = (value = settings.value) => {
  const custom = {};
  for (const [name, cfg] of Object.entries(value.ai?.custom || {})) {
    custom[name] = { ...cfg, apiKey: '', hasApiKey: !!cfg?.apiKey };
  }
  return {
    ...value,
    balance: { ...value.balance, apiKey: '', hasApiKey: !!value.balance?.apiKey },
    ai: { ...value.ai, custom },
  };
};
const quotaOptions = () => ({ lowAt: settings.value.quota.lowAt, criticalAt: settings.value.quota.criticalAt, resetSoonMs: settings.value.quota.resetSoonMin * MINUTE });

// She lives in one of three places: floating over the whole desktop in her own window once its
// runtime is set up, over the app window when its DevTools port is open, otherwise in the side
// pane. Each connection carries the transport that reaches it.
const bridge = new RendererBridge({ onMessage: onPetMessage, onWindows, log });
const panelPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.HAGEMI_PANEL_PORT) || 0;
const panelToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
const preloadFile = join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
const scripts = { pane: rendererSource({ embedded: true }).source, desktop: rendererSource({ desktop: true }).source };
const panel = panelPort ? new PanelServer({
  port: panelPort,
  token: panelToken,
  onMessage: onPetMessage,
  onDrop: client => { if (client.focusVisible) syncHostFocus(); },
  log,
  files: {
    page: panelPage,
    script: host => scripts[host] || scripts.pane,
    preload: () => { try { return readFileSync(preloadFile, 'utf8'); } catch { return ''; } },
    art: readArt,
  },
}) : null;
const pets = {
  post: (target, message) => target.transport.post(target, message),
  broadcast: message => { bridge.broadcast(message); panel?.broadcast(message); },
};
// After an update she restarts as the new version, and says so once she is back.
const updatedFile = join(dataDir, 'updated.json');
// The file is removed once she has said so, not at startup: she may restart again before any
// window is open to show it.
let justUpdated = null;
try { justUpdated = JSON.parse(readFileSync(updatedFile, 'utf8')); } catch { /* Not just updated. */ }
const updater = new Updater({
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  installedRoot: join(geminiDir, 'config', 'plugins', 'hagemi-pet-agy'),
  log,
  autoInstall: () => settings.value.autoInstallUpdates,
  onChange: update => pets.broadcast({ t: 'update', update }),
  onInstalled: state => {
    log(`updated to ${state.latestVersion || state.currentSha.slice(0, 7)}`);
    try { writeFileSync(updatedFile, JSON.stringify({ version: state.latestVersion || '', at: Date.now() })); } catch { /* Only the hello is lost. */ }
    pets.broadcast({ t: 'react', state: 'happy', gesture: 'hop', burst: 'sparkles' });
    // The host's restart_policy: always brings her back with the new modules and renderer.
    setTimeout(shutdown, 1500);
  },
});
// A check started in the meantime knows better than this first look at the checkout.
updater.local().then(local => { if (updater.state.phase === 'idle') updater.publish(local); });
const desktop = new DesktopPet({
  runtimeDir: desktopRuntimeDir, dataDir, scriptPath: DESKTOP_SCRIPT, log,
  getSettings: () => settings.value,
  onChange: placeHer,
});
const chat = new Chat({
  ls, models, log, cooldowns,
  getSettings: () => settings.value,
  getLanguage: language,
  getFacts: chatFacts,
  tmpDir: join(dataDir, 'tmp'),
  onChange: state => pets.broadcast({ t: 'chat', chat: state }),
  // A headless agy look would show up as a conversation of its own; she is not watching herself.
  onLook: (looking, conversationId) => monitor.ignoreNew(looking, conversationId),
});
const brain = new Brain({
  ls, budget, models, log, cooldowns,
  getSettings: () => settings.value,
  getLanguage: language,
  getPresence: () => presence,
  // Comments are paid for by their own models, not by the one selected for the agent: she stops
  // only once every model she may use is low.
  getQuotaLevel: () => {
    const levels = settings.value.ai.models.map(name => levelForModel(allBuckets, models.resolve(name)?.label || name)).filter(level => level != null);
    return levels.length ? Math.max(...levels) : null;
  },
  say: (result, trigger) => {
    let remarkId = null;
    if (result.ai) {
      const saved = remarks.add({
        trigger, language: result.language || language(),
        situation: result.situation || '', facts: result.facts || [],
        text: result.text, mood: result.mood || null, model: result.model || '',
      });
      remarkId = saved?.id || null;
      pets.broadcast({ t: 'remarks', remarks: remarks.list() });
    }
    pets.broadcast({ t: 'say', text: result.text, mood: result.mood, ai: result.ai, remarkId, force: trigger === 'greet' });
    if (process.env.HAGEMI_DEBUG) log(`${trigger}${result.ai ? ' (ai)' : ''}: ${result.text}`);
  },
});

// Her status panel: quota, then the chat in view, then the agents and her own AI tally.
function hudRows() {
  const strings = ui(), lang = language();
  const rows = [...quotaRows(quota.buckets, strings, lang), ...sessionRows(chatStats, facts.focus, strings, lang)];
  if (settings.value.balance.enabled) rows.push({ kind: 'head', label: strings.hud_balance }, balanceRow());
  if (rows.length) rows.push({ kind: 'rule' });
  rows.push({ label: strings.hud_agents, value: agentsValue(facts, strings, lang) });
  const usage = budget.usage;
  if (settings.value.ai.enabled) rows.push({ label: strings.hud_comments, value: `${usage.calls}/${settings.value.ai.maxPerDay} · ~${usage.tokens}` });
  if (!facts.connected) rows.push({ label: 'Antigravity', value: strings.hud_unavailable });
  return rows;
}

const wearing = () => outfitFor(settings.value.outfit, new Date());

function publishFacts(force = false) {
  // She naps when neither the agents nor you have done anything for a while.
  // In the side pane she cannot see you type elsewhere, so only the agents' quiet counts there.
  const idleMs = Math.min(facts.idleMs || 0, presence.visible && presence.idleMs != null ? presence.idleMs : Infinity);
  const state = chooseState({ ...facts, idleMs }, quota, { resetSoon: isResetSoon(quota, quotaOptions()) });
  if (lastState === 'sleeping' && state !== 'sleeping') moment('wake');
  lastState = state;
  const message = {
    t: 'facts', state, quota: quota.mood === 'empty' ? 'critical' : quota.mood, late: isLate(new Date()), outfit: wearing(),
    subagents: facts.subagents, stashLevel: quota.level, stashLabel: quota.level == null ? '' : `${Math.round(quota.level * 100)}%`, hud: hudRows(),
  };
  const json = JSON.stringify(message);
  if (process.env.HAGEMI_DEBUG && state !== lastLoggedState) {
    lastLoggedState = state;
    log(`state: ${state} (running ${facts.running}, subagents ${facts.subagents}, tool ${facts.lastTool || '-'}, category ${facts.category || '-'})`);
  }
  if (force || json !== lastFactsJson) {
    lastFactsJson = json;
    pets.broadcast(message);
  } else pets.broadcast({ t: 'heartbeat' });
}

function act(trigger) {
  const reaction = REACTIONS[trigger]?.react;
  if (reaction) pets.broadcast({ t: 'react', ...reaction });
}

function context(extra = {}) {
  return {
    running: facts.running, subagents: facts.subagents, category: facts.category, lastTool: facts.lastTool, recentTools: facts.recentTools, toolCount: facts.toolCount, title: facts.title,
    userText: facts.userText, agentText: facts.agentText, recentTurns: facts.recentTurns, quotaPercent: quota.level == null ? null : Math.round(quota.level * 100), model: selectedModel?.label,
    ...extra,
  };
}

// Say and act together: the reaction plays even when she stays quiet.
function moment(trigger, extra = {}, options = {}) {
  act(trigger);
  brain.consider(trigger, context(extra), options).catch(error => log(`remark failed: ${error.message}`));
}

function onEvent(event) {
  if (process.env.HAGEMI_DEBUG) log(`event: ${event.type}${event.name ? ` ${event.name}` : ''}${event.termination ? ` ${event.termination}` : ''}${event.isSubagent ? ' (subagent)' : ''}`);
  switch (event.type) {
    case 'turn_start':
      if (!activeSince) activeSince = Date.now();
      lastToolAt = Date.now();
      // A /compact is reported before its turn starts; she stays on the suitcase.
      if (Date.now() < compactingUntil) break;
      moment('turn_start');
      break;
    case 'turn_end': {
      // A turn that only compacted has nothing to celebrate, and "all done" would stomp the suitcase.
      if (event.compactedOnly || Date.now() < compactingUntil) break;
      const trigger = classifyTurnEnd(event);
      moment(trigger, {
        title: event.title, toolCount: event.toolCount, durationMin: Math.round((event.durationMs || 0) / MINUTE),
        userText: event.userText, agentText: event.agentText, recentTurns: event.recentTurns, recentTools: event.recentTools, vars: { count: event.toolCount || 0 },
      });
      break;
    }
    case 'tool':
      lastToolAt = Date.now();
      if (event.category === 'drawing') moment('drawing');
      break;
    case 'step_error':
      moment('step_error');
      break;
    case 'compact':
      compactingUntil = Date.now() + (REACTIONS.compact.react.ms || 5500);
      moment('compact');
      break;
    case 'context_big':
      moment('context_big', { title: event.title });
      break;
    case 'subagent_start': {
      const count = facts.subagents + 1;
      moment(count >= 3 ? 'subagent_many' : 'subagent_start', { vars: { count } });
      break;
    }
    case 'subagent_done':
      if (facts.subagents <= 1) moment('subagent_done');
      break;
    default:
      break;
  }
}

let previousRunning = 0, previousWaiting = false, turnProgressAt = 0, turnProgressTools = 0, lastLongRunAt = 0;
const monitor = new Monitor({
  ls, onEvent, log,
  onFacts(next) {
    const now = Date.now();
    facts = { ...next, quietMs: lastToolAt ? now - lastToolAt : 0 };
    if (next.waiting && !previousWaiting) moment('waiting');
    previousWaiting = next.waiting;
    if (next.running === 2 && previousRunning < 2) moment('busy');
    if (next.running >= 3 && previousRunning < 3) moment('swamped', { vars: { count: next.running } });
    if (next.running && !previousRunning) { turnProgressAt = now; turnProgressTools = next.toolCount || 0; }
    previousRunning = next.running;
    if (next.running || next.subagents) activeSince ||= now;
    else if (next.idleMs > 10 * MINUTE) activeSince = null;
    if (!next.running) { turnProgressAt = 0; turnProgressTools = 0; lastLongRunAt = 0; }
    else {
      if (next.longestRunMs >= 5 * MINUTE && now - lastLongRunAt >= 5 * MINUTE) {
        lastLongRunAt = now;
        turnProgressAt = now;
        turnProgressTools = next.toolCount || 0;
        moment('long_run', { durationMin: Math.round(next.longestRunMs / MINUTE) });
      } else if (!brain.inFlight) {
        const cadence = progressCadence(settings.value.chattiness, settings.value.ai);
        if (cadence && turnProgressAt) {
          const toolsSince = Math.max(0, (next.toolCount || 0) - turnProgressTools);
          const elapsedSec = (now - Math.max(turnProgressAt, brain.lastBubbleAt)) / 1000;
          if ((toolsSince >= cadence.tools && elapsedSec >= cadence.minGapSec) || elapsedSec >= cadence.sec) {
            turnProgressAt = now;
            turnProgressTools = next.toolCount || 0;
            const durationSec = Math.max(1, Math.round(next.longestRunMs / 1000));
            moment('turn_progress', durationSec >= 60 ? { durationMin: Math.round(durationSec / 60) } : { durationSec });
          }
        }
      }
    }
    publishFacts();
    refreshStats(next.focus);
  },
});

// Speed, first-token time and context for the chat in view. Only new model calls are fetched.
async function refreshStats(focus) {
  try {
    const before = JSON.stringify(chatStats);
    chatStats = await stats.refresh(focus);
    if (JSON.stringify(chatStats) !== before) publishFacts();
  } catch (error) {
    if (process.env.HAGEMI_DEBUG) log(`stats: ${error.message}`);
  }
}
monitor.onError = error => {
  if (facts.connected) log(`monitor: ${error.message}`);
  facts = { ...facts, connected: false };
};

async function pollQuota() {
  try {
    const response = await ls.call('RetrieveUserQuotaSummary');
    const now = Date.now();
    allBuckets = parseQuota(response, now);
    const next = summarize(allBuckets, selectedModel?.label || 'gemini', quotaOptions(), now);
    for (const event of quotaEvents(quota, next, quotaOptions())) {
      if (event.type === 'quota_ok') continue;
      moment(event.type, { vars: { left: event.type === 'reset_soon' ? formatDuration(event.resetInMs, language()) : `${Math.round(event.level * 100)}%` } });
    }
    quota = next;
    publishFacts();
  } catch (error) { log(`quota: ${error.message}`); }
}

// Which model the user has picked: she has opinions about the competition.
async function pollModel() {
  try {
    const state = await readFile(join(appDataDir, 'antigravity_state.pbtxt'), 'utf8');
    const id = state.match(/last_selected_agent_model:\s*(\S+)/)?.[1];
    if (!id) return;
    await models.refresh();
    const label = models.labelOf(id);
    if (!label) return;
    const next = { id, label, family: modelFamily(label) };
    const previous = selectedModel;
    selectedModel = next;
    if (previous && previous.id !== next.id) {
      if (next.family === 'claude' || next.family === 'gpt') moment(`model_rival_${next.family}`);
      else if (next.family === 'gemini' && previous.family !== 'gemini') moment('model_back');
    }
  } catch { /* The state file format is the app's own; she just goes without opinions. */ }
}

function balanceRow(result = thirdPartyBalance) {
  const strings = ui();
  return {
    label: result?.label || settings.value.balance.label || strings.hud_balance,
    value: result ? (result.ok ? result.display : fill(strings.balance_failed, { error: formatBalanceError(result.error, strings) })) : strings.balance_refreshing,
  };
}

async function pollBalance({ force = false } = {}) {
  const request = ++balanceRequest;
  const config = settings.value.balance;
  if (!config.enabled && !force) { thirdPartyBalance = null; lastBalancePollAt = 0; publishFacts(); return null; }
  lastBalancePollAt = Date.now();
  const job = (async () => {
    let result;
    try { result = await fetchThirdPartyBalance(config); } catch { result = { ok: false, label: config.label, error: 'network_error' }; }
    if (request === balanceRequest) {
      if (config.enabled) thirdPartyBalance = result;
      publishFacts();
    }
    return result;
  })();
  balanceInFlight = job;
  const result = await job;
  if (request !== balanceRequest && balanceInFlight) return balanceInFlight;
  return result;
}

function greet() {
  const now = new Date();
  const fest = festival(now);
  const scene = fest || `greet_${timeOfDay(now)}`;
  pets.broadcast({ t: 'react', state: scene, ms: 4200, gesture: 'hop', burst: 'sparkles' });
  brain.consider('greet', {}, { line: scene }).catch(() => {});
  if (justUpdated?.version && Date.now() - (Number(justUpdated.at) || 0) < 10 * MINUTE) {
    const version = String(justUpdated.version).slice(0, 32);
    setTimeout(() => pets.broadcast({ t: 'say', text: fill(ui().update_done, { version }), mood: 'smug', force: true }), 5200);
  }
  if (justUpdated) rmSync(updatedFile, { force: true });
  justUpdated = null;
}

function ambient() {
  for (const trigger of ambientTriggers({
    now: Date.now(), active: facts.running > 0, activeSinceMs: activeSince ? Date.now() - activeSince : 0,
    lastRemarkAgoMs: Date.now() - brain.lastBubbleAt, idleMs: Math.min(facts.idleMs || 0, presence.idleMs ?? Infinity),
    chattiness: settings.value.chattiness,
  })) {
    moment(trigger, { vars: { name: `${new Date().getHours()}:00` } });
    break;
  }
}

// One of her is plenty: while she floats elsewhere, the side pane keeps a little card instead.
const desktopClients = () => (panel ? [...panel.clients.values()].filter(client => client.host === 'desktop' && client.ready) : []);
const floatingWhere = () => (desktop.connected && desktopClients().length ? 'desktop' : floatingWindows ? 'window' : null);
function sendAway(client) {
  client.ready = false;
  client.away = true;
  pets.post(client, elsewhereMessage(floatingWhere(), ui()));
}
function refreshPanes() {
  if (!panel) return;
  const where = floatingWhere();
  for (const client of panel.clients.values()) {
    if (client.host === 'desktop') continue;
    if (where && client.ready) sendAway(client);
    else if (where && client.away) sendAway(client);
    else if (!where && client.away) { client.away = false; panel.remount(client); }
  }
}
function onWindows(count) {
  floatingWindows = count;
  if (!panel) return;
  log(count ? `floating over ${count} window${count > 1 ? 's' : ''}` : panel.count ? 'back in the side pane' : 'waiting in the side pane');
  refreshPanes();
}

// Where she should be, after the settings, the desktop runtime or its window changed.
let lastWhere = null;
function placeHer() {
  // The desktop window, once set up and wanted, replaces floating over the app window.
  bridge.setPaused(desktop.wanted && !!desktop.executable());
  if (!desktop.child && panel) for (const client of desktopClients()) panel.drop(client);
  const where = floatingWhere();
  if (where !== lastWhere) { lastWhere = where; refreshPanes(); }
  pets.broadcast({ t: 'desktop', desktop: desktop.status() });
}

// A pause waits for her goodbye wave; a resume in that moment takes the goodbye back.
let pauseTimer = null, waved = [];
function desktopAction(action) {
  switch (action) {
    case 'chat':
    case 'settings':
      for (const client of desktopClients()) pets.post(client, { t: 'command', name: action });
      break;
    case 'pause':
      // She waves goodbye before her window closes.
      settings.patch({ desktopFloat: false });
      pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() });
      clearTimeout(pauseTimer);
      waved = desktopClients();
      for (const client of waved) pets.post(client, { t: 'bye' });
      // Nobody to wave: close at once.
      pauseTimer = setTimeout(() => { pauseTimer = null; waved = []; desktop.sync(); placeHer(); }, waved.length ? 1300 : 0);
      break;
    case 'resume':
      if (pauseTimer) {
        // Her window is still open but she has started to leave it: load her in it again.
        clearTimeout(pauseTimer);
        pauseTimer = null;
        for (const client of waved) panel?.remount(client);
        waved = [];
      }
      settings.patch({ desktopFloat: true });
      pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() });
      desktop.retry();
      placeHer();
      break;
    case 'setup':
      if (!settings.value.desktopFloat) { settings.patch({ desktopFloat: true }); pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() }); }
      desktop.setup();
      break;
    default:
      break;
  }
}

// What she knows while chatting: the same kind of facts her comments get, never more.
function chatFacts(lang) {
  const zh = lang === 'zhs', lines = [];
  lines.push(`${zh ? '现在' : 'Time'}: ${new Date().toLocaleString(zh ? 'zh-CN' : 'en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`);
  lines.push(`${zh ? '运行中的代理' : 'Agents running'}: ${facts.running}${facts.subagents ? ` (+${facts.subagents} ${zh ? '个分身' : 'subagents'})` : ''}`);
  if (quota.level != null) lines.push(`${zh ? '额度（小鱼干）剩余' : 'Quota (dried fish) left'}: ${Math.round(quota.level * 100)}%`);
  if (selectedModel) lines.push(`${zh ? '用户给代理选的模型' : "The user's agent model"}: ${selectedModel.label}`);
  if (settings.value.ai.contextLevel !== 'minimal' && facts.title) lines.push(`${zh ? '当前对话标题' : 'Current chat title'}: ${scrub(facts.title, 70)}`);
  if (settings.value.ai.contextLevel === 'snippets' && facts.recentTurns?.length) {
    lines.push(...selectRecentTurns(facts.recentTurns, { language: lang, maxTokens: 350, maxTurns: 4 }));
  }
  return lines;
}

async function chatTurn(message, from) {
  let image = typeof message.image === 'string' ? message.image : null;
  // Over the app window the sidecar takes the picture itself; her page has hidden her for it.
  if (message.look && !image && from.transport === bridge) {
    try { image = await bridge.capture(from); } catch (error) { log(`capture: ${error.message}`); }
    pets.post(from, { t: 'captured' });
  }
  if (message.look && !image) { chat.note('chat_error_capture'); if (!String(message.text || '').trim()) return; }
  await chat.send({ text: message.text, image });
}

// Side panes say which conversation they belong to as they come into view and leave it: the
// panel follows the one shown most recently, else the conversation picked from view times.
function syncHostFocus() {
  if (!panel) return;
  let chosen = null;
  for (const client of panel.clients.values()) {
    if (client.host === 'desktop' || !client.focusVisible) continue;
    if (!chosen || client.focusAt > chosen.focusAt) chosen = client;
  }
  monitor.setHostFocus(chosen ? chosen.focusId : undefined);
}

function updateAppLanguage(next, { notify = true } = {}) {
  if (typeof next !== 'string' || !next) return false;
  const before = language();
  appLanguage = next;
  if (language() === before) return false;
  if (notify) {
    pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() });
    refreshPanes();
    publishFacts();
  }
  return true;
}

let greeted = false;
function onPetMessage(message, from) {
  switch (message.type) {
    case 'focus':
      if (from.transport === panel && from.host !== 'desktop') {
        from.focusId = typeof message.conversationId === 'string' ? message.conversationId.trim().slice(0, 128) : '';
        from.focusVisible = message.visible === true;
        if (from.focusVisible) from.focusAt = Date.now();
        syncHostFocus();
      }
      break;
    case 'ready': {
      let langChanged = false;
      if (from.transport === panel && from.host === 'desktop') {
        langChanged = updateAppLanguage(message.language, { notify: false });
        desktop.connected = true;
        const beforeWhere = lastWhere;
        placeHer();
        if (langChanged) {
          pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() });
          if (lastWhere === beforeWhere) refreshPanes();
        }
      } else if (from.transport === panel && floatingWhere()) {
        sendAway(from);
        break;
      } else {
        langChanged = updateAppLanguage(message.language, { notify: false });
        if (langChanged) {
          pets.broadcast({ t: 'settings', settings: publicSettings(), ui: ui() });
          refreshPanes();
        }
      }
      pets.post(from, { t: 'hello', settings: publicSettings(), ui: ui(), outfit: wearing() });
      pets.post(from, { t: 'update', update: updater.state });
      pets.post(from, { t: 'desktop', desktop: desktop.status() });
      pets.post(from, { t: 'chat', chat: chat.state() });
      pets.post(from, { t: 'remarks', remarks: remarks.list() });
      lastFactsJson = '';
      publishFacts(true);
      sendModelChoices(from);
      if (!greeted) { greeted = true; setTimeout(greet, 900); }
      break;
    }
    case 'chat_send':
      chatTurn(message, from).catch(error => log(`chat: ${error.message}`));
      break;
    case 'chat_clear':
      chat.clear();
      break;
    case 'chat_followup': {
      const found = remarks.get(message.id);
      if (found) chat.seedRemark(found);
      break;
    }
    case 'remarks_clear':
      remarks.clear();
      pets.broadcast({ t: 'remarks', remarks: [] });
      break;
    case 'chat_model': {
      // Picked in the chat window: it goes to the top of the list and answers from the next turn.
      const label = String(message.model || '').trim().slice(0, 80);
      if (label) changeSettings({ ai: { models: promote(settings.value.ai.models, label) } });
      break;
    }
    case 'desktop':
      desktopAction(String(message.action));
      break;
    case 'panelOpened':
      pets.post(from, { t: 'update', update: updater.state });
      break;
    case 'update_check':
      updater.check();
      break;
    case 'update_install':
      updater.install();
      break;
    case 'query_balance': {
      const wantThirdParty = settings.value.balance.enabled || !!message.test;
      Promise.all([pollQuota(), pollBalance({ force: wantThirdParty })]).then(([, fetched]) => {
        const strings = ui(), lang = language();
        const knownBuckets = allBuckets.filter(b => b.remaining != null);
        const tp = wantThirdParty && fetched ? { ...fetched, enabled: true } : null;
        const rows = quotaRows(knownBuckets, strings, lang);
        if (tp) rows.push({ kind: 'head', label: strings.hud_balance }, balanceRow(fetched));
        pets.post(from, { t: 'balance_report', rows, updatedAt: Date.now() });
        if (message.speak) {
          const mood = (tp && !tp.ok) || quota.mood === 'empty' || quota.mood === 'critical' ? 'oops' : 'happy';
          pets.post(from, { t: 'say', text: formatBalanceSpeech(knownBuckets, tp, strings, lang), mood, ai: false, force: true });
        }
      }).catch(() => pets.post(from, { t: 'balance_report', rows: [], updatedAt: Date.now() }));
      break;
    }
    case 'art':
      pets.post(from, { t: 'art', name: message.name, data: readArt(message.name) });
      break;
    case 'settings': {
      // The desktop window is switched on and off through desktopAction, so it can wave goodbye.
      const { desktopFloat, ...change } = message.patch || {};
      changeSettings(change);
      if (typeof desktopFloat === 'boolean' && desktopFloat !== settings.value.desktopFloat) desktopAction(desktopFloat ? 'resume' : 'pause');
      break;
    }
    case 'ai_test':
      testCustomApi(from, message.ai, message.id);
      break;
    case 'presence':
      // Side panes being replaced by a floating pet still send one presence before sendAway disposes them.
      if (from.transport === panel && (from.away || (from.host !== 'desktop' && message.host !== 'desktop' && floatingWhere()))) break;
      presence = { visible: !!message.visible, focused: !!message.focused, idleMs: message.idleMs == null ? null : Number(message.idleMs) || 0 };
      updateAppLanguage(message.language);
      break;
    case 'remount':
      from.transport.remount(from);
      break;
    case 'talk':
      brain.consider('talk', context(), { force: true, line: 'talk_offline' }).catch(() => {});
      break;
    case 'touch': {
      const known = ['poke', 'pet', 'coax', 'annoyed', 'puffed', 'redhot', 'sulk', 'shaken', 'grab'];
      if (known.includes(message.kind)) brain.consider(message.kind, {}).catch(() => {});
      break;
    }
    case 'error':
      log(`pet error: ${String(message.message).slice(0, 400)}`);
      break;
    default:
      break;
  }
}

// Every window hears about a new language or model list: the pane and the desktop window each
// have their own settings form and chat header.
function changeSettings(change) {
  const before = settings.value;
  const beforeLang = language();
  settings.patch(change);
  const after = settings.value;
  const langChanged = language() !== beforeLang;
  const providerChanged = before.ai.provider !== after.ai.provider;
  const customChanged = JSON.stringify(before.ai.custom) !== JSON.stringify(after.ai.custom);
  const modelsChanged = JSON.stringify(before.ai.models) !== JSON.stringify(after.ai.models) || before.ai.fallbackToOthers !== after.ai.fallbackToOthers || providerChanged;
  if (providerChanged || modelsChanged || customChanged || before.ai.enabled !== after.ai.enabled) brain.resetBackoff();
  const chatModelChanged = modelsChanged || customChanged;
  const balanceChanged = JSON.stringify(before.balance) !== JSON.stringify(after.balance);
  if (after.language !== before.language || modelsChanged || after.size !== before.size || after.customSizePx !== before.customSizePx || after.bubbleScale !== before.bubbleScale || after.outfit !== before.outfit || balanceChanged) {
    pets.broadcast({ t: 'settings', settings: publicSettings(after), ui: ui() });
  }
  if (langChanged) refreshPanes();
  if (balanceChanged) { thirdPartyBalance = null; pollBalance(); }
  if (chatModelChanged) pets.broadcast({ t: 'chat', chat: chat.state() });
  publishFacts();
}

async function testCustomApi(target, override = null, id = null) {
  const replyId = id != null ? { id } : {};
  if (override && typeof override === 'object') changeSettings({ ai: override });
  const ai = settings.value.ai;
  const lang = language();
  const check = validateCustomApiConfig(ai);
  if (!check.ok) {
    const error = check.reason === 'invalid_url'
      ? (lang === 'zhs' ? 'API 地址必须以 http:// 或 https:// 开头' : 'API Base URL must start with http:// or https://.')
      : (lang === 'zhs'
        ? '请先选择自定义来源并填写模型名（官方地址需填 API Key）'
        : 'Select a custom provider and fill in the model (and API key for default endpoints).');
    pets.post(target, { t: 'ai_test', ...replyId, ok: false, error });
    return;
  }
  const { config } = check;
  try {
    const prompt = buildPrompt({
      language: lang,
      situation: lang === 'zhs' ? '用户正在测试自定义 API 连接' : 'The user is testing the custom API connection',
      facts: [],
      personaExtra: ai.personaExtra,
    });
    const res = await callCustomApi({
      provider: config.provider, baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, prompt, timeoutMs: 20000,
    });
    const parsed = parseReply(res.text, lang);
    if (!parsed) {
      pets.post(target, {
        t: 'ai_test',
        ...replyId,
        ok: false,
        error: lang === 'zhs'
          ? '模型返回了空回复（思考模型可能耗尽了输出额度）'
          : 'Model returned an empty reply (thinking models may have exhausted output tokens).',
      });
      return;
    }
    brain.resetBackoff();
    pets.post(target, { t: 'ai_test', ...replyId, ok: true, preview: parsed.line });
  } catch (error) {
    const safe = redactSecrets(String(error.message || error), config.apiKey || process.env.HAGEMI_API_KEY || '').slice(0, 200);
    pets.post(target, { t: 'ai_test', ...replyId, ok: false, error: safe });
  }
}

async function sendModelChoices(target) {
  try {
    const configs = await models.refresh();
    pets.post(target, { t: 'models', models: configs.map(c => c.label), usage: budget.usage });
  } catch { /* The picker falls back to a free-text field. */ }
}

const timers = [setInterval(pollQuota, 60000), setInterval(pollModel, 20000), setInterval(ambient, MINUTE), setInterval(() => { if (settings.value.balance.enabled && Date.now() - lastBalancePollAt >= settings.value.balance.pollIntervalMin * MINUTE) pollBalance(); }, MINUTE)];
// Background checks install a new release by themselves unless that is turned off.
const checkUpdates = () => { if (settings.value.autoCheckUpdates) updater.check({ auto: true }); };
timers.push(setTimeout(checkUpdates, 15000), setInterval(checkUpdates, UPDATE_INTERVAL_MS));
for (const timer of timers) timer.unref?.();
pollModel().then(pollQuota);
if (settings.value.balance.enabled) pollBalance();
monitor.start();
if (panel) {
  // Wait for panel + desktop placement before starting CDP so we never mount a second pet
  // inside the app window while the floating desktop host is starting up.
  panel.start().then(port => {
    log(`side pane on 127.0.0.1:${port}`);
    // The desktop window reaches her through the same loopback server and token.
    desktop.port = port;
    desktop.token = panelToken;
    desktop.sync();
    placeHer();
    bridge.start();
  }).catch(error => {
    log(`side pane unavailable: ${error.message}`);
    bridge.start();
  });
} else {
  bridge.start();
}
// Setup may also happen from a terminal (scripts/setup-desktop.mjs): notice when it is done.
timers.push(setInterval(() => { const before = desktop.status().installed; desktop.sync(); if (desktop.status().installed !== before) placeHer(); }, 10000));
timers.at(-1).unref?.();
log(`started, data in ${dataDir}`);

// Keep the process alive even when every timer above is unreferenced.
const keepAlive = setInterval(() => {}, 1 << 30);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(keepAlive);
  monitor.stop();
  const force = setTimeout(() => process.exit(0), 2500);
  force.unref?.();
  // The desktop window would leave by itself once this process is gone; closing it now is tidier
  // and lets the next sidecar, after an update, start a fresh one at once.
  await Promise.all([bridge.stop(), desktop.stop()]);
  await panel?.stop();
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, shutdown);

// Uninstalling while she runs fails on Windows: the app's launcher keeps the plugin folder open
// and the uninstall stops halfway, with her files gone. Leave then, so a second try succeeds.
const manifest = join(dirname(fileURLToPath(import.meta.url)), 'sidecar.json');
const orphanCheck = setInterval(() => {
  if (existsSync(manifest)) return;
  log('plugin files removed, leaving');
  shutdown();
}, 5000);
orphanCheck.unref?.();
