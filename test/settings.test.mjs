import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { outfitFor } from '../sidecars/pet/lib/director.mjs';
import { DEFAULTS, MIN_INTERVAL_MIN, sanitize, SettingsStore } from '../sidecars/pet/lib/settings.mjs';

test('defaults match the promises in the README', () => {
  assert.deepEqual(DEFAULTS.ai.models, ['Gemini 4 Hydrogen (Low)']);
  assert.equal(DEFAULTS.ai.fallbackToOthers, true);
  assert.equal(DEFAULTS.language, 'auto');
  assert.equal(DEFAULTS.ai.enabled, true);
  assert.equal(DEFAULTS.ai.pauseBelowQuota, 0.1);
  assert.equal(DEFAULTS.ai.contextLevel, 'snippets');
  assert.equal(DEFAULTS.autoCheckUpdates, true);
});

test('the default rate and daily token budget match the README', () => {
  assert.equal(DEFAULTS.ai.minIntervalMin, 2);
  assert.equal(DEFAULTS.ai.maxPerHour, 30);
  assert.equal(DEFAULTS.ai.maxPerDay, 300);
  assert.equal(DEFAULTS.ai.dailyTokenBudget, 200000);
});

test('old settings files pick up new defaults but keep real choices', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  writeFileSync(file, JSON.stringify({ language: 'zhs', ai: { enabled: true, model: 'Gemini 3.8 Flash (Low)', minIntervalMin: 10, maxPerHour: 7, maxPerDay: 24, dailyTokenBudget: 12000, pauseBelowQuota: 0.15 } }));
  const { value } = new SettingsStore(file);
  assert.equal(value.language, 'zhs');
  assert.equal(value.ai.maxPerHour, 7, 'a value the user changed stays');
  assert.equal(value.ai.minIntervalMin, DEFAULTS.ai.minIntervalMin);
  assert.equal(value.ai.maxPerDay, DEFAULTS.ai.maxPerDay);
  assert.equal(value.ai.dailyTokenBudget, DEFAULTS.ai.dailyTokenBudget);
  assert.equal(value.ai.pauseBelowQuota, DEFAULTS.ai.pauseBelowQuota);
  assert.deepEqual(value.ai.models, DEFAULTS.ai.models, 'the retired default model follows the new one');
  assert.equal(value.ai.model, undefined);
});

test('a retired model moves to the new default, but a model the user picked stays', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-'));
  const load = ai => { const file = join(dir, 'settings.json'); writeFileSync(file, JSON.stringify({ version: 2, ai })); return new SettingsStore(file).value.ai.models; };
  assert.deepEqual(load({ model: 'Gemini 3.8 Flash (Low)' }), ['Gemini 4 Hydrogen (Low)']);
  assert.deepEqual(load({ model: 'Gemini 4 Neon (Medium)' }), ['Gemini 4 Neon (Medium)'], 'the one model picked before becomes the list');
  assert.deepEqual(load({ models: ['Gemini 3.8 Flash (Low)', 'Gemini 4 Neon (Medium)'] }), ['Gemini 4 Neon (Medium)']);
});

test('only changes are saved, so later default improvements reach everyone', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  new SettingsStore(file).patch({ language: 'zhs', ai: { maxPerHour: 9 } });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 2, language: 'zhs', ai: { maxPerHour: 9 } });
  const reloaded = new SettingsStore(file);
  assert.equal(reloaded.value.ai.maxPerHour, 9);
  assert.equal(reloaded.value.ai.maxPerDay, DEFAULTS.ai.maxPerDay);
  assert.equal(reloaded.value.ai.pauseBelowQuota, 0.1);
  // Going back to a default forgets the override.
  reloaded.patch({ ai: { maxPerHour: DEFAULTS.ai.maxPerHour } });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 2, language: 'zhs' });
});

test('an explicitly saved quota cutoff still overrides the new default', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  writeFileSync(file, JSON.stringify({ version: 2, ai: { pauseBelowQuota: 0.05 } }));
  assert.equal(new SettingsStore(file).value.ai.pauseBelowQuota, 0.05);
});

test('junk input cannot break her', () => {
  const value = sanitize({ language: 'klingon', size: 99, ai: { maxPerDay: 'lots', minIntervalMin: -5, contextLevel: 'everything', models: 42, fallbackToOthers: 'sure' }, quota: { lowAt: 7 }, position: { x: 'a' } });
  assert.equal(value.language, 'auto');
  assert.equal(value.size, 'm');
  assert.equal(value.ai.maxPerDay, DEFAULTS.ai.maxPerDay);
  assert.equal(value.ai.minIntervalMin, MIN_INTERVAL_MIN);
  assert.equal(value.ai.contextLevel, DEFAULTS.ai.contextLevel);
  assert.deepEqual(value.ai.models, DEFAULTS.ai.models);
  assert.equal(value.ai.fallbackToOthers, true);
  assert.equal(value.quota.lowAt, 0.9);
  assert.equal(value.position, null);
});

test('saved settings survive a restart, and patches merge', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  const store = new SettingsStore(file);
  store.patch({ language: 'zhs', ai: { maxPerHour: 2 } });
  store.patch({ size: 'l', autoCheckUpdates: false, position: { x: 0.2, y: 0.4 } });
  const reloaded = new SettingsStore(file);
  assert.equal(reloaded.value.language, 'zhs');
  assert.equal(reloaded.value.size, 'l');
  assert.equal(reloaded.value.autoCheckUpdates, false);
  assert.equal(reloaded.value.ai.maxPerHour, 2);
  assert.deepEqual(reloaded.value.ai.models, DEFAULTS.ai.models);
  assert.deepEqual(reloaded.value.position, { x: 0.2, y: 0.4 });
  assert.ok(JSON.parse(readFileSync(file, 'utf8')));
});

test('a corrupt settings file falls back to defaults', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  writeFileSync(file, '{ not json');
  assert.equal(new SettingsStore(file).value.language, 'auto');
});

test('docking is remembered with the position', () => {
  const value = sanitize({ position: { x: 0, y: 0.5, dock: 'left' } });
  assert.equal(value.position.dock, 'left');
  assert.equal(sanitize({ position: { x: 0, y: 0.5, dock: 'sideways' } }).position.dock, undefined);
});

test('the side pane keeps its own spot', () => {
  const value = sanitize({ position: { x: 0.9, y: 0.9 }, panelPosition: { x: 0.5, y: 0.7, dock: 'right' } });
  assert.deepEqual(value.position, { x: 0.9, y: 0.9 });
  assert.deepEqual(value.panelPosition, { x: 0.5, y: 0.7, dock: 'right' });
  assert.equal(sanitize({ panelPosition: { x: 'left' } }).panelPosition, null);
});

test('the floating desktop pet has its own spot and display, and is on by default', () => {
  assert.equal(DEFAULTS.desktopFloat, true);
  const value = sanitize({ desktopFloat: false, desktopPosition: { x: 0.2, y: 0.9, dock: 'left' }, desktopDisplay: 2528732444 });
  assert.equal(value.desktopFloat, false);
  assert.deepEqual(value.desktopPosition, { x: 0.2, y: 0.9, dock: 'left' });
  assert.equal(value.desktopDisplay, 2528732444);
  assert.equal(sanitize({ desktopDisplay: -1720893 }).desktopDisplay, -1720893, 'Windows display ids can be negative');
  for (const bad of ['1', 1.5, {}]) assert.equal(sanitize({ desktopDisplay: bad }).desktopDisplay, null, JSON.stringify(bad));
  assert.equal(sanitize({ desktopFloat: 'yes' }).desktopFloat, true);
});

test('the model list is kept in order, each name once, and saved as a whole', () => {
  assert.deepEqual(sanitize({ ai: { models: [' Gemini 4 Neon (Medium) ', 'Gemini 4 Neon (Medium)', 7, '', 'Gemini 4 Carbon (High)'] } }).ai.models, ['Gemini 4 Neon (Medium)', 'Gemini 4 Carbon (High)']);
  assert.deepEqual(sanitize({ ai: { models: [] } }).ai.models, DEFAULTS.ai.models, 'an empty list keeps a model to talk with');
  assert.equal(sanitize({ ai: { models: Array.from({ length: 20 }, (_, i) => `M${i}`) } }).ai.models.length, 8);
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  const store = new SettingsStore(file);
  store.patch({ ai: { models: ['Gemini 4 Neon (Medium)', 'Gemini 4 Hydrogen (Low)'], fallbackToOthers: false } });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).ai, { models: ['Gemini 4 Neon (Medium)', 'Gemini 4 Hydrogen (Low)'], fallbackToOthers: false });
  assert.deepEqual(new SettingsStore(file).value.ai.models, ['Gemini 4 Neon (Medium)', 'Gemini 4 Hydrogen (Low)']);
});

test('custom API settings are stored per provider, preserve invalid URLs for UI validation, and migrate legacy flat fields', () => {
  const bad = sanitize({
    ai: {
      provider: 'unknown',
      custom: {
        openai: { baseUrl: 'localhost:11434/v1', apiKey: '  sk-test  ', model: '  deepseek-flash  ' },
      },
    },
  });
  assert.equal(bad.ai.provider, 'antigravity');
  assert.equal(bad.ai.custom.openai.baseUrl, 'localhost:11434/v1', 'non-http URL is kept so validation can surface an error instead of falling back to OpenAI');
  assert.equal(bad.ai.custom.openai.apiKey, 'sk-test');
  assert.equal(bad.ai.custom.openai.model, 'deepseek-flash');
  assert.equal(bad.ai.custom.anthropic.apiKey, '', 'other providers remain isolated');

  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  const store = new SettingsStore(file);
  store.patch({
    ai: {
      provider: 'openai',
      custom: {
        openai: { baseUrl: 'https://api.deepseek.com/', apiKey: 'sk-ds', model: 'deepseek-flash' },
      },
    },
  });
  store.patch({
    ai: {
      provider: 'anthropic',
      custom: {
        anthropic: { apiKey: 'sk-ant', model: 'claude-haiku-5-5' },
      },
    },
  });
  // Partial patch on one provider does not wipe its other fields or other providers.
  store.patch({ ai: { custom: { openai: { model: 'gpt-5.4-nano' } } } });
  const reloaded = new SettingsStore(file);
  assert.equal(reloaded.value.ai.provider, 'anthropic');
  assert.equal(reloaded.value.ai.custom.openai.baseUrl, 'https://api.deepseek.com');
  assert.equal(reloaded.value.ai.custom.openai.apiKey, 'sk-ds');
  assert.equal(reloaded.value.ai.custom.openai.model, 'gpt-5.4-nano');
  assert.equal(reloaded.value.ai.custom.anthropic.apiKey, 'sk-ant');
  assert.equal(reloaded.value.ai.custom.anthropic.model, 'claude-haiku-5-5');
  assert.equal(reloaded.value.ai.custom.gemini.apiKey, '');

  // Legacy flat fields migrate only into the provider they were saved under.
  const legacyFile = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  writeFileSync(legacyFile, JSON.stringify({
    version: 2,
    ai: { provider: 'openai', apiBaseUrl: 'https://api.deepseek.com/', apiKey: 'sk-legacy', apiModel: 'deepseek-flash' },
  }));
  const migrated = new SettingsStore(legacyFile);
  assert.equal(migrated.value.ai.custom.openai.baseUrl, 'https://api.deepseek.com');
  assert.equal(migrated.value.ai.custom.openai.apiKey, 'sk-legacy');
  assert.equal(migrated.value.ai.custom.openai.model, 'deepseek-flash');
  assert.equal(migrated.value.ai.custom.anthropic.apiKey, '');
});

test('customSizePx, bubbleScale, and balance settings sanitize and merge cleanly', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  const store = new SettingsStore(file);
  store.patch({ customSizePx: 40, balance: { enabled: true, label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/' } });
  assert.equal(store.value.customSizePx, 80);

  assert.equal(store.value.balance.enabled, true);
  assert.equal(store.value.balance.label, 'DeepSeek');
  assert.equal(store.value.balance.pollIntervalMin, 15);

  store.patch({ customSizePx: 999, balance: { pollIntervalMin: 5 } });
  assert.equal(store.value.customSizePx, 500);
  assert.equal(store.value.balance.label, 'DeepSeek', 'nested balance fields survive partial updates');
  assert.equal(store.value.balance.pollIntervalMin, 5);

  store.patch({ customSizePx: 0, bubbleScale: 145 });
  assert.equal(store.value.customSizePx, 0);
  assert.equal(store.value.bubbleScale, 145);
  assert.equal(sanitize({ bubbleScale: 20 }).bubbleScale, 60);
  assert.equal(sanitize({ bubbleScale: 300 }).bubbleScale, 180);
  assert.equal(sanitize({ bubbleScale: 'bad' }).bubbleScale, 100);
  assert.equal(sanitize({ customSizePx: 'bad', balance: { provider: 'unknown' } }).customSizePx, 0);

  assert.equal(sanitize({ balance: { provider: 'unknown' } }).balance.provider, 'auto');
});

test('aggressive AI cadence settings allow 10–15 second intervals and higher caps', () => {
  const fifteen = sanitize({ ai: { minIntervalMin: 0.25, maxPerHour: 240, maxPerDay: 2000, dailyTokenBudget: 1000000 } });
  assert.equal(fifteen.ai.minIntervalMin, 0.25);
  assert.equal(fifteen.ai.maxPerHour, 240);
  assert.equal(fifteen.ai.maxPerDay, 2000);
  assert.equal(fifteen.ai.dailyTokenBudget, 1000000);
  const capped = sanitize({ ai: { minIntervalMin: 0.05, maxPerHour: 999, maxPerDay: 9999, dailyTokenBudget: 9999999 } });
  assert.equal(capped.ai.minIntervalMin, MIN_INTERVAL_MIN);
  assert.equal(capped.ai.maxPerHour, 360);
  assert.equal(capped.ai.maxPerDay, 3000);
  assert.equal(capped.ai.dailyTokenBudget, 2000000);
});

test('changing her back during a holiday lasts through restarts and later holidays', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hagemi-')), 'settings.json');
  const holidays = [new Date(2026, 11, 25), new Date(2027, 0, 1), new Date(2027, 1, 6), new Date(2027, 11, 25)];
  const store = new SettingsStore(file);
  for (const day of holidays) assert.equal(outfitFor(store.value.outfit, day), 'winter');
  store.patch({ outfit: 'default' });
  store.patch({ muted: true });
  const restarted = new SettingsStore(file);
  for (const day of holidays) assert.equal(outfitFor(restarted.value.outfit, day), 'default');
});

test('the outfit defaults to automatic and only takes known choices', () => {
  assert.equal(DEFAULTS.outfit, 'auto');
  for (const outfit of ['auto', 'default', 'winter']) assert.equal(sanitize({ outfit }).outfit, outfit);
  for (const outfit of ['summer', true, 1, null]) assert.equal(sanitize({ outfit }).outfit, 'auto');
});
