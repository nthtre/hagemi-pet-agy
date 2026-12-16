// User settings: validated on the way in, so a hand-edited or stale file can never break her.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CUSTOM_PROVIDERS } from './custom-api.mjs';

export const DEFAULTS = Object.freeze({
  language: 'auto',
  size: 'm',
  customSizePx: 0,
  bubbleScale: 100,
  animation: 'balanced',
  followCursor: true,
  outfit: 'auto',
  autoCheckUpdates: true,
  autoInstallUpdates: true,
  quotaHoverDelayMs: 650,
  hidden: false,
  hiddenUntil: 0,
  muted: false,
  chattiness: 'normal',
  position: null,
  panelPosition: null,
  // Float on the desktop in her own window once its runtime is set up; off keeps her in the pane.
  desktopFloat: true,
  desktopPosition: null,
  desktopDisplay: null,
  quota: Object.freeze({ lowAt: 0.25, criticalAt: 0.1, resetSoonMin: 20 }),
  balance: Object.freeze({
    enabled: false,
    provider: 'auto',
    label: 'API',
    baseUrl: '',
    apiKey: '',
    currency: '¥',
    jsonPath: '',
    pollIntervalMin: 15,
  }),
  ai: Object.freeze({
    enabled: true,
    provider: 'antigravity',
    // Tried in order for her comments and her chat: when one fails, the next answers.
    models: Object.freeze(['Gemini 4 Hydrogen (Low)']),
    // Once every listed model has failed, other Gemini models with quota may still answer.
    fallbackToOthers: true,
    // Saved per provider so switching AI sources never sends a key to the wrong endpoint.
    custom: Object.freeze({
      openai: Object.freeze({ baseUrl: '', apiKey: '', model: '' }),
      anthropic: Object.freeze({ baseUrl: '', apiKey: '', model: '' }),
      gemini: Object.freeze({ baseUrl: '', apiKey: '', model: '' }),
    }),
    minIntervalMin: 2,
    maxPerHour: 30,
    maxPerDay: 300,
    dailyTokenBudget: 200000,
    pauseBelowQuota: 0.1,
    contextLevel: 'snippets',
    onlyWhenFocused: true,
    personaExtra: '',
  }),
});

const oneOf = (value, options, fallback) => (options.includes(value) ? value : fallback);
const number = (value, low, high, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(high, Math.max(low, parsed)) : fallback;
};
const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
const customBaseUrl = (value, fallback) => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 300);
  if (!trimmed) return '';
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed.replace(/\/+$/, '') : trimmed;
};
const customSizePx = (value, fallback) => {
  if (value === null || value === 0) return 0;
  if (typeof value === 'string' && !value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return parsed <= 0 ? 0 : Math.round(Math.min(500, Math.max(80, parsed)));
};
export const MAX_MODELS = 8;
export const MIN_INTERVAL_SEC = 10;
export const MIN_INTERVAL_MIN = MIN_INTERVAL_SEC / 60;
// Model names in order, each once; an empty or unreadable list keeps what was there.
const names = (value, fallback) => {
  if (!Array.isArray(value)) return fallback;
  const list = [...new Set(value.filter(name => typeof name === 'string').map(name => name.trim().slice(0, 80)).filter(Boolean))].slice(0, MAX_MODELS);
  return list.length ? list : fallback;
};
// Where she sits, as fractions of the view, and the edge she is docked to if any.
const place = (value, fallback) => (value === null ? null : value && Number.isFinite(value.x) && Number.isFinite(value.y)
  ? { x: number(value.x, 0, 1, 0.8), y: number(value.y, 0, 1, 0.8), ...(value.dock === 'left' || value.dock === 'right' ? { dock: value.dock } : {}) } : fallback);

const SETTINGS_VERSION = 2;
// Version 1 saved every value, defaults included, which would have pinned them forever.
// Values still matching the old defaults were never chosen, so they follow the new ones.
const V1_AI_DEFAULTS = { minIntervalMin: 10, maxPerHour: 4, maxPerDay: 24, dailyTokenBudget: 12000, pauseBelowQuota: 0.15 };
// Models that were once the default and no longer exist: whoever has one follows the new default.
const RETIRED_MODELS = ['Gemini 3.8 Flash (Low)'];
function migrate(saved) {
  const ai = { ...saved.ai };
  // Before the list, there was one model.
  if (typeof ai.model === 'string' && !Array.isArray(ai.models) && !RETIRED_MODELS.includes(ai.model)) ai.models = [ai.model];
  delete ai.model;
  if (Array.isArray(ai.models)) ai.models = ai.models.filter(name => !RETIRED_MODELS.includes(name));
  // Legacy flat custom-API fields: move only to the provider they were saved under.
  if (ai.apiBaseUrl !== undefined || ai.apiKey !== undefined || ai.apiModel !== undefined) {
    if (CUSTOM_PROVIDERS.includes(ai.provider)) {
      const existing = ai.custom && typeof ai.custom === 'object' ? ai.custom : {};
      const entry = existing[ai.provider] && typeof existing[ai.provider] === 'object' ? existing[ai.provider] : {};
      ai.custom = {
        ...existing,
        [ai.provider]: {
          baseUrl: entry.baseUrl ?? ai.apiBaseUrl,
          apiKey: entry.apiKey ?? ai.apiKey,
          model: entry.model ?? ai.apiModel,
        },
      };
    }
    delete ai.apiBaseUrl;
    delete ai.apiKey;
    delete ai.apiModel;
  }
  if (!(saved.version >= SETTINGS_VERSION)) for (const [key, value] of Object.entries(V1_AI_DEFAULTS)) if (ai[key] === value) delete ai[key];
  return { ...saved, ai };
}

// Only what differs from the defaults is stored, so improving a default reaches everyone.
function changedFrom(defaults, value) {
  const out = {};
  for (const [key, current] of Object.entries(value)) {
    const fallback = defaults[key];
    if (current && typeof current === 'object' && fallback && typeof fallback === 'object' && !Array.isArray(current)) {
      const nested = changedFrom(fallback, current);
      if (Object.keys(nested).length) out[key] = nested;
    } else if (JSON.stringify(current) !== JSON.stringify(fallback)) out[key] = current;
  }
  return out;
}

export function sanitize(input = {}, base = DEFAULTS) {
  const quota = input.quota || {}, balance = input.balance || {}, ai = input.ai || {};
  const customInput = ai.custom && typeof ai.custom === 'object' ? ai.custom : {};
  const custom = {};
  for (const name of CUSTOM_PROVIDERS) {
    const entry = customInput[name] && typeof customInput[name] === 'object' ? customInput[name] : {};
    const baseEntry = base.ai?.custom?.[name] || DEFAULTS.ai.custom[name];
    custom[name] = {
      baseUrl: customBaseUrl(entry.baseUrl, baseEntry.baseUrl),
      apiKey: typeof entry.apiKey === 'string' ? entry.apiKey.trim().slice(0, 300) : baseEntry.apiKey,
      model: typeof entry.model === 'string' ? entry.model.trim().slice(0, 120) : baseEntry.model,
    };
  }
  return {
    language: oneOf(input.language, ['auto', 'en', 'zhs'], base.language),
    size: oneOf(input.size, ['xs', 's', 'm', 'l', 'xl'], base.size),
    customSizePx: customSizePx(input.customSizePx, base.customSizePx),
    bubbleScale: Math.round(number(input.bubbleScale, 60, 180, base.bubbleScale)),
    animation: oneOf(input.animation, ['smooth', 'balanced', 'saver'], base.animation),
    followCursor: bool(input.followCursor, base.followCursor),
    outfit: oneOf(input.outfit, ['auto', 'default', 'winter'], base.outfit),
    autoCheckUpdates: bool(input.autoCheckUpdates, base.autoCheckUpdates),
    autoInstallUpdates: bool(input.autoInstallUpdates, base.autoInstallUpdates),
    quotaHoverDelayMs: Math.round(number(input.quotaHoverDelayMs, 0, 10000, base.quotaHoverDelayMs)),
    hidden: bool(input.hidden, base.hidden),
    hiddenUntil: number(input.hiddenUntil, 0, 8.64e15, base.hiddenUntil),
    muted: bool(input.muted, base.muted),
    chattiness: oneOf(input.chattiness, ['quiet', 'normal', 'chatty'], base.chattiness),
    position: place(input.position, base.position),
    panelPosition: place(input.panelPosition, base.panelPosition),
    desktopFloat: bool(input.desktopFloat, base.desktopFloat),
    desktopPosition: place(input.desktopPosition, base.desktopPosition),
    desktopDisplay: input.desktopDisplay === null || Number.isSafeInteger(input.desktopDisplay) ? input.desktopDisplay : base.desktopDisplay,
    quota: {
      lowAt: number(quota.lowAt, 0.01, 0.9, base.quota.lowAt),
      criticalAt: number(quota.criticalAt, 0.005, 0.5, base.quota.criticalAt),
      resetSoonMin: number(quota.resetSoonMin, 1, 180, base.quota.resetSoonMin),
    },
    balance: {
      enabled: bool(balance.enabled, base.balance.enabled),
      provider: oneOf(balance.provider, ['auto', 'deepseek', 'openai_billing', 'custom_json'], base.balance.provider),
      label: typeof balance.label === 'string' ? (balance.label.trim().slice(0, 24) || DEFAULTS.balance.label) : base.balance.label,
      baseUrl: typeof balance.baseUrl === 'string' ? balance.baseUrl.trim().slice(0, 300) : base.balance.baseUrl,
      apiKey: typeof balance.apiKey === 'string' ? balance.apiKey.trim().slice(0, 300) : base.balance.apiKey,
      currency: typeof balance.currency === 'string' ? (balance.currency.trim().slice(0, 6) || DEFAULTS.balance.currency) : base.balance.currency,
      jsonPath: typeof balance.jsonPath === 'string' ? balance.jsonPath.trim().slice(0, 120) : base.balance.jsonPath,
      pollIntervalMin: Math.round(number(balance.pollIntervalMin, 1, 1440, base.balance.pollIntervalMin)),
    },
    ai: {
      enabled: bool(ai.enabled, base.ai.enabled),
      provider: oneOf(ai.provider, ['antigravity', ...CUSTOM_PROVIDERS], base.ai.provider),
      models: names(ai.models, [...base.ai.models]),
      fallbackToOthers: bool(ai.fallbackToOthers, base.ai.fallbackToOthers),
      custom,
      minIntervalMin: number(ai.minIntervalMin, MIN_INTERVAL_MIN, 1440, base.ai.minIntervalMin),
      maxPerHour: Math.round(number(ai.maxPerHour, 0, 360, base.ai.maxPerHour)),
      maxPerDay: Math.round(number(ai.maxPerDay, 0, 3000, base.ai.maxPerDay)),
      dailyTokenBudget: number(ai.dailyTokenBudget, 0, 2000000, base.ai.dailyTokenBudget),
      pauseBelowQuota: number(ai.pauseBelowQuota, 0, 1, base.ai.pauseBelowQuota),
      contextLevel: oneOf(ai.contextLevel, ['minimal', 'titles', 'snippets'], base.ai.contextLevel),
      onlyWhenFocused: bool(ai.onlyWhenFocused, base.ai.onlyWhenFocused),
      personaExtra: typeof ai.personaExtra === 'string' ? ai.personaExtra.slice(0, 600) : base.ai.personaExtra,
    },
  };
}

export class SettingsStore {
  constructor(file) {
    this.file = file;
    let saved = {};
    try { saved = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { /* First run or unreadable: defaults. */ }
    this.value = sanitize(migrate(saved));
  }

  patch(change = {}) {
    const custom = {};
    for (const name of CUSTOM_PROVIDERS) {
      custom[name] = { ...this.value.ai.custom[name], ...change.ai?.custom?.[name] };
    }
    const merged = {
      ...this.value,
      ...change,
      quota: { ...this.value.quota, ...change.quota },
      balance: { ...this.value.balance, ...change.balance },
      ai: { ...this.value.ai, ...change.ai, custom },
    };
    this.value = sanitize(merged, this.value);
    this.save();
    return this.value;
  }

  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: SETTINGS_VERSION, ...changedFrom(DEFAULTS, this.value) }, null, 2));
      renameSync(temporary, this.file);
    } catch { /* Settings are a convenience; failing to save must not stop the pet. */ }
  }
}
