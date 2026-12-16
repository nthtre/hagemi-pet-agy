import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Brain, Budget, ModelResolver, RECENT_TURNS_TOKEN_BUDGET, selectRecentTurns } from '../sidecars/pet/lib/brain.mjs';
import { REACTIONS } from '../sidecars/pet/lib/director.mjs';
import { estimateTokens } from '../sidecars/pet/lib/persona.mjs';
import { DEFAULTS, sanitize } from '../sidecars/pet/lib/settings.mjs';

function harness(overrides = {}) {
  let now = Date.parse('2026-11-03T12:00:00Z');
  const said = [], calls = [];
  const ls = {
    call: async (method, body) => {
      if (method === 'GetCascadeModelConfigData') return { clientModelConfigs: [
        { label: 'Gemini 3.8 Flash (High)', modelOrAlias: { model: 'MODEL_HIGH' }, quotaInfo: { remainingFraction: 1 } },
        { label: 'Gemini 4 Hydrogen (Low)', modelOrAlias: { model: 'MODEL_LOW' }, quotaInfo: { remainingFraction: overrides.modelQuota ?? 1 } },
        { label: 'Claude Opus 5.5 (Low)', modelOrAlias: { model: 'MODEL_CLAUDE' }, quotaInfo: { remainingFraction: 1 } },
      ] };
      calls.push({ method, body });
      if (overrides.fail) throw new Error('offline');
      const failure = overrides.failures?.[body.model];
      if (failure) throw failure;
      return { response: overrides.reply ?? 'smug|Extremely well done, nya.' };
    },
  };
  const settings = { value: sanitize({ ...overrides.settings, ai: { ...DEFAULTS.ai, ...overrides.settings?.ai } }) };
  const presence = { visible: true, focused: true, ...overrides.presence };
  const budget = new Budget(null, () => now);
  const brain = new Brain({
    ls, budget, models: new ModelResolver(ls), callCustomApi: overrides.callCustomApi, now: () => now, random: () => 0,
    getSettings: () => settings.value, getLanguage: () => overrides.language || 'en', getPresence: () => presence,
    getQuotaLevel: () => overrides.quotaLevel ?? 0.9, say: (result, trigger) => said.push({ ...result, trigger }),
  });
  return { brain, said, calls, budget, settings, advance: minutes => { now += minutes * 60000; } };
}
const context = { running: 1, title: 'Refactor', toolCount: 9 };
const modelCalls = calls => calls.filter(c => c.method === 'GetModelResponse');

test('a salient moment gets a model comment with the chosen model', async () => {
  const { brain, said, calls } = harness();
  const result = await brain.consider('turn_done_big', context);
  assert.equal(result.ai, true);
  assert.equal(result.text, 'Extremely well done, nya.');
  assert.equal(result.mood, 'smug');
  assert.equal(said.length, 1);
  assert.equal(modelCalls(calls)[0].body.model, 'MODEL_LOW', 'defaults to Gemini 4 Hydrogen (Low)');
});

test('small moments never spend tokens', async () => {
  const { brain, calls, said } = harness();
  await brain.consider('turn_canceled', context);
  assert.equal(modelCalls(calls).length, 0);
  assert.equal(said[0].ai, false);
});

test('turning AI off means scripted lines only', async () => {
  const { brain, calls, said } = harness({ settings: { ai: { enabled: false } } });
  await brain.consider('turn_done_big', { ...context, vars: { count: 9 } });
  assert.equal(modelCalls(calls).length, 0);
  assert.equal(said[0].ai, false);
  assert.ok(said[0].text.length > 0);
});

test('nobody watching, no tokens', async () => {
  const { brain, calls } = harness({ presence: { focused: false } });
  await brain.consider('turn_done_big', context);
  assert.equal(modelCalls(calls).length, 0);
});

test('the 10% quota cutoff applies to both the bucket and the model itself', async () => {
  for (const source of ['quotaLevel', 'modelQuota']) {
    for (const level of [0.09, 0.1, 0.101]) {
      const { brain, calls, said } = harness({ [source]: level, settings: { ai: { fallbackToOthers: false } } });
      await brain.consider('turn_done_big', context);
      assert.equal(modelCalls(calls).length, level > 0.1 ? 1 : 0, `${source}: ${level}`);
      assert.equal(said[0].ai, level > 0.1);
    }
  }
});

test('the minimum interval spaces out model calls', async () => {
  const { brain, calls, advance } = harness({ settings: { ai: { minIntervalMin: 10 } } });
  await brain.consider('turn_done_big', { ...context, title: 'one' });
  advance(3);
  await brain.consider('turn_done_big', { ...context, title: 'two' });
  assert.equal(modelCalls(calls).length, 1);
  advance(10);
  await brain.consider('turn_done_big', { ...context, title: 'three' });
  assert.equal(modelCalls(calls).length, 2);
});

test('hourly and daily caps hold', async () => {
  const { brain, calls, advance } = harness({ settings: { ai: { minIntervalMin: 1, maxPerHour: 2, maxPerDay: 3 } } });
  for (let i = 0; i < 4; i++) { await brain.consider('turn_done_big', { ...context, title: `a${i}` }); advance(2); }
  assert.equal(modelCalls(calls).length, 2, 'hourly cap');
  advance(70);
  for (let i = 0; i < 4; i++) { await brain.consider('turn_done_big', { ...context, title: `b${i}` }); advance(2); }
  assert.equal(modelCalls(calls).length, 3, 'daily cap');
});

test('the token budget holds', async () => {
  const { brain, calls } = harness({ settings: { ai: { dailyTokenBudget: 50 } } });
  await brain.consider('turn_done_big', context);
  assert.equal(modelCalls(calls).length, 0);
});

test('the same situation is not asked about twice', async () => {
  const { brain, calls, advance } = harness();
  await brain.consider('turn_done_big', context);
  advance(20);
  await brain.consider('turn_done_big', context);
  assert.equal(modelCalls(calls).length, 1);
});

test('a low model hands the comment to the next one in the list', async () => {
  const { brain, calls } = harness({ modelQuota: 0.05 });
  await brain.consider('turn_done_big', context);
  assert.deepEqual(modelCalls(calls).map(c => c.body.model), ['MODEL_HIGH']);
});

test('comments walk the user\'s list, share rests with the chat, and stop on an account error', async () => {
  const cooldowns = new Map();
  const rate = Object.assign(new Error('GetModelResponse returned 429'), { status: 429 });
  const { brain, calls } = harness({ failures: { MODEL_CLAUDE: rate }, settings: { ai: { models: ['Claude Opus 5.5 (Low)', 'Gemini 3.8 Flash (High)'], fallbackToOthers: false } } });
  brain.cooldowns = cooldowns;
  const result = await brain.consider('turn_done_big', context);
  assert.equal(result.ai, true);
  assert.deepEqual(modelCalls(calls).map(c => c.body.model), ['MODEL_CLAUDE', 'MODEL_HIGH']);
  assert.equal(cooldowns.get('MODEL_CLAUDE').kind, 'rate', 'resting where the chat can see it');
  const denied = Object.assign(new Error('GetModelResponse returned 403'), { status: 403 });
  const locked = harness({ failures: { MODEL_LOW: denied } });
  await locked.brain.consider('turn_done_big', context);
  assert.deepEqual(modelCalls(locked.calls).map(c => c.body.model), ['MODEL_LOW'], 'a 403 would fail on every model');
});

test('failures fall back to a scripted line and back off', async () => {
  const { brain, calls, said, advance } = harness({ fail: true, settings: { ai: { fallbackToOthers: false } } });
  const first = await brain.consider('turn_done_big', { ...context, title: 'a' });
  assert.equal(first.ai, false);
  assert.equal(said.length, 1);
  advance(1);
  await brain.consider('turn_done_big', { ...context, title: 'b' });
  assert.equal(modelCalls(calls).length, 1, 'still backing off');
  advance(3);
  await brain.consider('turn_done_big', { ...context, title: 'c' });
  assert.equal(modelCalls(calls).length, 2);
});

test('she does not talk over herself', async () => {
  const { brain, said, advance } = harness({ settings: { ai: { enabled: false } } });
  await brain.consider('turn_done', context);
  advance(0.5);
  await brain.consider('subagent_start', context);
  assert.equal(said.length, 1, 'inside the bubble gap');
  await brain.consider('quota_critical', { vars: { left: '5%' } });
  assert.equal(said.length, 2, 'urgent moments go through');
});

test('chattiness moves the bar', async () => {
  const quiet = harness({ settings: { chattiness: 'quiet', ai: { enabled: false } } });
  await quiet.brain.consider('turn_done', context);
  assert.equal(quiet.said.length, 0);
  const chatty = harness({ settings: { chattiness: 'chatty', ai: { enabled: false } } });
  await chatty.brain.consider('turn_start', context);
  assert.equal(chatty.said.length, 1);
});

test('a forced remark (double-click) still respects the budget', async () => {
  const { brain, calls, said } = harness({ settings: { ai: { dailyTokenBudget: 10 } } });
  await brain.consider('talk', context, { force: true, line: 'talk_offline' });
  assert.equal(modelCalls(calls).length, 0);
  assert.equal(said[0].ai, false);
});

test('the prompt carries the persona and scrubbed context, within a sane size', async () => {
  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz123456';
  const { brain, calls } = harness();
  await brain.consider('turn_error', { ...context, userText: `use ${secret} please ${'x'.repeat(4000)}`, agentText: '```js\nconst password = 1;\n```' });
  const { prompt } = modelCalls(calls)[0].body;
  assert.match(prompt, /Hagemi/);
  assert.ok(!prompt.includes(secret));
  assert.ok(!prompt.includes('password'));
  assert.ok(prompt.length < 2600, `prompt is ${prompt.length} chars`);
});

test('minimal context withholds titles and excerpts', async () => {
  const { brain, calls } = harness({ settings: { ai: { contextLevel: 'minimal' } } });
  await brain.consider('turn_error', { ...context, title: 'SECRET PROJECT', userText: 'SECRET TEXT', agentText: 'SECRET REPLY' });
  assert.ok(!modelCalls(calls)[0].body.prompt.includes('SECRET'));
});

test('excerpts allow 200 user characters and 1,000 agent characters in either language', async () => {
  for (const language of ['en', 'zhs']) {
    for (const extra of [0, 1]) {
      const userText = `🐈${'喵'.repeat(199 + extra)}`;
      const agentText = `🐾${'好'.repeat(999 + extra)}`;
      const { brain, calls } = harness({ language });
      await brain.consider('turn_error', { ...context, userText, agentText });
      const { prompt } = modelCalls(calls)[0].body;
      const user = prompt.match(language === 'zhs' ? /^用户说: (.+)$/m : /^User said: (.+)$/m)[1];
      const agent = prompt.match(language === 'zhs' ? /^代理说: (.+)$/m : /^Agent said: (.+)$/m)[1];
      assert.equal(user, `🐈${'喵'.repeat(199)}${extra ? '…' : ''}`);
      assert.equal(agent, `🐾${'好'.repeat(999)}${extra ? '…' : ''}`);
    }
  }
});

test('titles context withholds excerpts', async () => {
  const { brain, calls } = harness({ settings: { ai: { contextLevel: 'titles' } } });
  await brain.consider('turn_error', { ...context, userText: 'PRIVATE REQUEST', agentText: 'PRIVATE REPLY' });
  const { prompt } = modelCalls(calls)[0].body;
  assert.match(prompt, /Chat title: Refactor/);
  assert.ok(!prompt.includes('PRIVATE'));
});

test('Chinese remarks ask for Chinese', async () => {
  const { brain, calls } = harness({ language: 'zhs', reply: 'smug|本喵极其厉害喵。' });
  const result = await brain.consider('turn_done_big', context);
  assert.match(modelCalls(calls)[0].body.prompt, /哈基米/);
  assert.equal(result.text, '本喵极其厉害喵。');
});

test('model names resolve loosely, preferring the cheap variant', async () => {
  const ls = { call: async () => ({ clientModelConfigs: [
    { label: 'Gemini 3.8 Flash (High)', modelOrAlias: { model: 'H' } },
    { label: 'Gemini 3.8 Flash (Low)', modelOrAlias: { model: 'L' } },
  ] }) };
  const models = new ModelResolver(ls);
  await models.refresh();
  assert.equal(models.resolve('gemini 3.8 flash').id, 'L');
  assert.equal(models.resolve('Gemini 3.8 Flash (High)').id, 'H');
  assert.equal(models.resolve('MODEL_RAW').id, 'MODEL_RAW');
  assert.equal(models.resolve('nonexistent'), null);
});

test('custom API provider bypasses Antigravity LS and quota cutoff, records usage, and returns remark metadata', async () => {
  const customCalls = [];
  const { brain, calls, said, budget } = harness({
    quotaLevel: 0.01,
    settings: { ai: { provider: 'openai', custom: { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-x', model: 'deepseek-flash' } } } },
    callCustomApi: async args => {
      customCalls.push(args);
      return { text: 'happy|External API works, nya!', totalTokens: 321 };
    },
  });
  const result = await brain.consider('turn_done_big', context);
  assert.equal(modelCalls(calls).length, 0);
  assert.equal(customCalls.length, 1);
  assert.equal(customCalls[0].provider, 'openai');
  assert.equal(customCalls[0].model, 'deepseek-flash');
  assert.equal(result.ai, true);
  assert.equal(result.text, 'External API works, nya!');
  assert.equal(result.model, 'deepseek-flash');
  assert.ok(result.situation);
  assert.ok(Array.isArray(result.facts) && result.facts.length > 0);
  assert.equal(said[0].ai, true);
  assert.equal(budget.usage.tokens, 321);
});

test('missing or invalid custom API config falls back safely, empty replies still count in token budget, and resetBackoff clears cooldown', async () => {
  const missing = harness({
    settings: { ai: { provider: 'gemini', custom: { gemini: { baseUrl: '', apiKey: '', model: 'gemini-3.5-flash-lite' } } } },
    callCustomApi: async () => { throw new Error('should not be called'); },
  });
  const fallback = await missing.brain.consider('turn_done_big', { ...context, vars: { count: 9 } });
  assert.equal(fallback.ai, false);

  const badUrl = harness({
    settings: { ai: { provider: 'openai', custom: { openai: { baseUrl: 'localhost:11434/v1', apiKey: 'sk-local', model: 'llama3' } } } },
    callCustomApi: async () => { throw new Error('must never send with invalid URL'); },
  });
  const badUrlFallback = await badUrl.brain.consider('turn_done_big', { ...context, vars: { count: 9 } });
  assert.equal(badUrlFallback.ai, false);

  const emptyReply = harness({
    settings: { ai: { provider: 'gemini', custom: { gemini: { baseUrl: '', apiKey: 'AIzaTestKey123', model: 'gemini-2.5-flash' } } } },
    callCustomApi: async () => ({ text: '', totalTokens: 160 }),
  });
  const emptyResult = await emptyReply.brain.consider('turn_done_big', { ...context, vars: { count: 9 } });
  assert.equal(emptyResult.ai, false, 'empty reply falls back to scripted line');
  assert.equal(emptyReply.budget.usage.calls, 1, 'empty reply still counts as a billed call');
  assert.equal(emptyReply.budget.usage.tokens, 160, 'empty reply tokens are recorded in the budget');

  let failNext = true;
  let attempts = 0;
  const failing = harness({
    settings: { ai: { provider: 'anthropic', custom: { anthropic: { baseUrl: 'https://proxy.local', apiKey: '', model: 'claude-haiku-5-5' } } } },
    callCustomApi: async () => {
      attempts++;
      if (failNext) throw new Error('boom');
      return { text: 'smug|Back online, nya.', totalTokens: 50 };
    },
  });
  await failing.brain.consider('turn_done_big', { ...context, title: 'first' });
  assert.equal(attempts, 1);
  failing.advance(1);
  await failing.brain.consider('turn_done_big', { ...context, title: 'second' });
  assert.equal(attempts, 1, 'blocked by backoff');
  failNext = false;
  failing.brain.resetBackoff();
  failing.advance(3);
  const recovered = await failing.brain.consider('turn_done_big', { ...context, title: 'third' });
  assert.equal(attempts, 2);
  assert.equal(recovered.ai, true);
});

test('a scripted bubble does not starve an AI-worthy moment right after it', async () => {
  const { brain, calls, said, advance } = harness({ settings: { chattiness: 'chatty', ai: { minIntervalMin: 0.5 } } });
  // Scripted (non-AI) bubble sets lastBubbleAt.
  await brain.consider('turn_canceled', context);
  assert.equal(said.length, 1);
  assert.equal(said[0].ai, false);
  // 5 seconds later (inside chatty's 20s bubble gap), an AI-eligible moment still gets through.
  advance(5 / 60);
  const second = await brain.consider('turn_done', { ...context, title: 'Next' });
  assert.equal(second.ai, true);
  assert.equal(modelCalls(calls).length, 1);
  // Inside the gap right after an AI bubble, another non-urgent AI trigger waits.
  advance(5 / 60);
  const third = await brain.consider('turn_done_big', { ...context, title: 'TooSoon' });
  assert.equal(third, null);
});

test('chatty mode with a 30-second AI interval fires consecutive AI comments every 35 seconds', async () => {
  const { brain, calls, advance } = harness({ settings: { chattiness: 'chatty', ai: { minIntervalMin: 0.5, maxPerHour: 120 } } });
  const a = await brain.consider('turn_done', { ...context, title: 'Step 1', toolCount: 2 });
  assert.equal(a.ai, true);
  advance(35 / 60);
  const b = await brain.consider('turn_done', { ...context, title: 'Step 2', toolCount: 3 });
  assert.equal(b.ai, true);
  advance(40 / 60);
  const c = await brain.consider('turn_progress', { ...context, title: 'Step 3', toolCount: 6, category: 'writing' });
  assert.equal(c.ai, true);
  assert.equal(modelCalls(calls).length, 3);
});

test('a 15-second AI interval drives consecutive turn_progress comments at 15-second cadence', async () => {
  const { brain, calls, advance } = harness({ settings: { chattiness: 'normal', ai: { minIntervalMin: 0.25, maxPerHour: 240 } } });
  const first = await brain.consider('turn_progress', { ...context, toolCount: 2, durationSec: 15, category: 'reading' });
  assert.equal(first.ai, true);
  assert.ok(first.facts.includes('Duration (sec): 15'));
  advance(15 / 60);
  const second = await brain.consider('turn_progress', { ...context, toolCount: 2, durationSec: 30, category: 'reading' });
  assert.equal(second.ai, true);
  advance(15 / 60);
  const third = await brain.consider('turn_progress', { ...context, toolCount: 2, durationSec: 30, category: 'reading' });
  assert.equal(third.ai, true, 'repeated mid-turn check-ins are not blocked by seen dedup');
  assert.equal(modelCalls(calls).length, 3);
});

test('dedup expires after 30 minutes and does not block forced talk or idle musings', async () => {
  const { brain, calls, advance } = harness({ settings: { chattiness: 'chatty', ai: { minIntervalMin: 0.5 } } });
  await brain.consider('turn_done_big', context);
  advance(31);
  await brain.consider('turn_done_big', context);
  assert.equal(modelCalls(calls).length, 2, 'same situation allowed again after 30 minutes');

  advance(1);
  await brain.consider('talk', context, { force: true, line: 'talk_offline' });
  advance(1);
  await brain.consider('talk', context, { force: true, line: 'talk_offline' });
  assert.equal(modelCalls(calls).length, 4, 'forced double-clicks are not suppressed by seen dedup');

  advance(5);
  await brain.consider('idle_ponder', context);
  advance(5);
  await brain.consider('idle_ponder', context);
  assert.equal(modelCalls(calls).length, 6, 'idle musings are not suppressed by seen dedup');
});

test('AI remarks return model and scrubbed context metadata, and every AI trigger has a situation label', async () => {
  const { brain } = harness();
  const result = await brain.consider('turn_done', { ...context, title: 'Fix bug', userText: 'help me', agentText: 'done' });
  assert.equal(result.ai, true);
  assert.equal(result.model, 'Gemini 4 Hydrogen (Low)');
  assert.equal(result.language, 'en');
  assert.match(result.situation, /finished/i);
  assert.ok(result.facts.some(line => line.includes('Chat title: Fix bug')));

  for (const [trigger, reaction] of Object.entries(REACTIONS)) {
    if (!reaction.ai) continue;
    for (const lang of ['en', 'zhs']) {
      const { situation } = brain.describe(trigger, context, lang);
      assert.notEqual(situation, trigger, `${lang} missing situation description for ${trigger}`);
    }
  }
});

test('selectRecentTurns keeps the latest user and agent turns inside a token budget', () => {
  const turns = [
    { role: 'user', text: 'First question about the database schema.' },
    { role: 'agent', text: 'Checked migrations and found a missing index.' },
    { role: 'user', text: 'Please add the index and keep sk-secret1234567890abcd out of logs.' },
    { role: 'agent', text: 'A'.repeat(4000) },
  ];
  const en = selectRecentTurns(turns, { language: 'en', maxTokens: 220 });
  assert.ok(en.some(line => line.startsWith('User: Please add the index')), 'latest user turn is never crowded out by a huge agent reply');
  assert.ok(en.some(line => line.includes('[secret]')), 'secrets inside turns are scrubbed');
  assert.ok(en.at(-1).startsWith('Agent: '), 'turns remain in chronological order');
  assert.ok(estimateTokens(en.join('\n')) <= 220, `expected <= 220 tokens, got ${estimateTokens(en.join('\n'))}`);

  const zhTurns = [
    { role: 'user', text: '先帮我看看为什么侧边栏没有跟着切换语言' },
    { role: 'agent', text: '我查到 changeSettings 没有调用 refreshPanes，所以被送走的侧边栏卡片停留在旧语言。' },
    { role: 'user', text: '顺便把吐槽回看加上，投喂摘要要带最近几轮对话' },
    { role: 'agent', text: '好'.repeat(1200) },
  ];
  const zhs = selectRecentTurns(zhTurns, { language: 'zhs', maxTokens: 300 });
  assert.ok(zhs.some(line => line.startsWith('用户: 顺便把吐槽回看加上')), 'Chinese latest user turn survives huge reply');
  assert.ok(zhs.at(-1).startsWith('代理: '), 'Chinese turns stay chronological');
  assert.ok(estimateTokens(zhs.join('\n')) <= 300, `expected <= 300 tokens, got ${estimateTokens(zhs.join('\n'))}`);
  assert.equal(RECENT_TURNS_TOKEN_BUDGET, 600);
});

test('describe uses recentTurns and recentTools under snippets, and withholds turns under titles/minimal', () => {
  const recentTurns = [
    { role: 'user', text: 'Check tests' },
    { role: 'agent', text: 'All 219 tests pass.' },
  ];
  const full = harness();
  const { facts } = full.brain.describe('turn_progress', { ...context, title: 'Ship it', recentTools: ['read_file', 'edit_file'], recentTurns }, 'en');
  assert.ok(facts.includes('Recent tools: read_file, edit_file'));
  assert.ok(facts.includes('User: Check tests'));
  assert.ok(facts.includes('Agent: All 219 tests pass.'));

  const titlesOnly = harness({ settings: { ai: { contextLevel: 'titles' } } });
  const { facts: titleFacts } = titlesOnly.brain.describe('turn_progress', { ...context, title: 'Ship it', recentTurns }, 'en');
  assert.ok(titleFacts.includes('Chat title: Ship it'));
  assert.ok(!titleFacts.some(line => line.includes('Check tests')));
});

test('no other bubble slips in while an AI comment is on its way', async () => {
  let release;
  const { brain, said } = harness();
  const call = brain.ls.call;
  brain.ls.call = async (method, body) => {
    if (method === 'GetModelResponse') await new Promise(resolve => { release = resolve; });
    return call(method, body);
  };
  const pending = brain.consider('turn_done_big', context);
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(await brain.consider('subagent_many', context), null);
  release();
  await pending;
  assert.deepEqual(said.map(s => s.trigger), ['turn_done_big']);
  assert.equal(said[0].ai, true);
});
