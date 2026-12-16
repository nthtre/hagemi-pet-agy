import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { agySlug, candidateModels, Chat, classifyError, COOLDOWN_MS, HISTORY_LIMIT, lookWithAgy, parseChatReply, systemPrompt } from '../sidecars/pet/lib/chat.mjs';

const MINUTE = 60000;
const CONFIGS = [
  { label: 'Gemini 4 Carbon (High)', id: 'MODEL_CARBON_HIGH', remaining: 0.9 },
  { label: 'Gemini 4 Hydrogen (Low)', id: 'MODEL_HYDROGEN_LOW', remaining: 0.8 },
  { label: 'Gemini 4 Neon (Medium)', id: 'MODEL_NEON_MEDIUM', remaining: 0.4 },
  { label: 'Claude Opus 5.5 (Low)', id: 'MODEL_CLAUDE', remaining: 1 },
];
// One scratch folder for every test, removed at the end.
const SCRATCH = mkdtempSync(join(tmpdir(), 'hagemi-chat-'));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
const PROBE = 'What single colour fills this image? Answer with one English word.';
const failure = (status, code, detail = '') => Object.assign(new Error(`GetModelResponse returned ${status}`), { status, code, detail });

// A language server that answers per model, recording what it was asked.
// look stands in for agy, which a test must never run for real.
function harness({ answers = {}, model = 'Gemini 4 Carbon (High)', list = [model], fallbackToOthers = true, configs = CONFIGS, aiOverrides = {}, callCustomApi, look = async () => ({ text: 'happy|Stub look.', conversationId: null }) } = {}) {
  let clock = 1_000_000;
  const calls = [], changes = [], looks = [];
  const ls = {
    async call(method, body) {
      calls.push({ method, body });
      const answer = answers[body.model];
      const value = await (typeof answer === 'function' ? answer(body) : answer);
      if (value instanceof Error) throw value;
      return { response: value ?? 'happy|Nya!' };
    },
  };
  const models = {
    configs,
    refresh: async () => configs,
    resolve: wanted => configs.find(c => c.label === wanted) || null,
  };
  const settings = { ai: { provider: 'antigravity', models: list, fallbackToOthers, personaExtra: '', ...aiOverrides } };
  const chat = new Chat({
    ls, models, callCustomApi, getSettings: () => settings, getLanguage: () => 'en', tmpDir: SCRATCH,
    now: () => clock, onChange: state => changes.push(state), look, onLook: (looking, id) => looks.push([looking, id]),
  });
  return { chat, calls, changes, looks, settings, advance: ms => { clock += ms; } };
}

test('errors sort into rests of the right length, or a stop', () => {
  assert.equal(classifyError(failure(429)), 'rate');
  assert.equal(classifyError(failure(500, 'resource_exhausted')), 'rate');
  assert.equal(classifyError(failure(500, 'internal', 'Quota exceeded for this model')), 'rate');
  for (const status of [500, 502, 503, 504]) assert.equal(classifyError(failure(status)), 'overload', String(status));
  assert.equal(classifyError(new Error('GetModelResponse timed out')), 'overload');
  assert.equal(classifyError(failure(404)), 'missing');
  assert.equal(classifyError(failure(500, 'unknown', 'unknown model MODEL_X')), 'missing');
  for (const status of [400, 401, 403]) assert.equal(classifyError(failure(status)), 'fatal', String(status));
  assert.deepEqual(COOLDOWN_MS, { rate: 10 * MINUTE, overload: 2 * MINUTE, missing: 6 * 60 * MINUTE });
});

test('the chosen model goes first, then quick Gemini models with quota, never the rivals', () => {
  const order = candidateModels(CONFIGS, CONFIGS[0], new Map(), 0).map(c => c.id);
  assert.deepEqual(order, ['MODEL_CARBON_HIGH', 'MODEL_HYDROGEN_LOW', 'MODEL_NEON_MEDIUM']);
  const empty = [{ ...CONFIGS[0], remaining: 0 }, ...CONFIGS.slice(1)];
  assert.deepEqual(candidateModels(empty, empty[0], new Map(), 0).map(c => c.id), ['MODEL_HYDROGEN_LOW', 'MODEL_NEON_MEDIUM'], 'an empty bowl is skipped');
  const resting = new Map([['MODEL_CARBON_HIGH', { until: 50 }]]);
  assert.deepEqual(candidateModels(CONFIGS, CONFIGS[0], resting, 10).map(c => c.id), ['MODEL_HYDROGEN_LOW', 'MODEL_NEON_MEDIUM']);
  assert.deepEqual(candidateModels(CONFIGS, CONFIGS[0], resting, 60)[0].id, 'MODEL_CARBON_HIGH', 'back once rested');
});

test('the user\'s list goes first in its own order, and extras only when allowed', () => {
  const [carbon, hydrogen, neon, claude] = CONFIGS;
  assert.deepEqual(candidateModels(CONFIGS, [neon, claude, carbon], new Map(), 0).map(c => c.id), ['MODEL_NEON_MEDIUM', 'MODEL_CLAUDE', 'MODEL_CARBON_HIGH', 'MODEL_HYDROGEN_LOW'], 'a listed rival is the user\'s call');
  assert.deepEqual(candidateModels(CONFIGS, [neon, claude], new Map(), 0, { others: false }).map(c => c.id), ['MODEL_NEON_MEDIUM', 'MODEL_CLAUDE']);
  const resting = new Map([['MODEL_NEON_MEDIUM', { until: 50 }], ['MODEL_CLAUDE', { until: 40 }]]);
  assert.deepEqual(candidateModels(CONFIGS, [neon, claude], resting, 0, { others: false }).map(c => c.id), ['MODEL_CLAUDE'], 'all resting: the soonest awake');
  assert.equal(hydrogen.id, 'MODEL_HYDROGEN_LOW');
});

test('a failing model hands over to the next one in the user\'s list, not the quickest', async () => {
  const { chat, calls } = harness({ list: ['Gemini 4 Carbon (High)', 'Gemini 4 Neon (Medium)'], answers: { MODEL_CARBON_HIGH: failure(503) } });
  await chat.send({ text: 'hello' });
  assert.deepEqual(calls.map(c => c.body.model), ['MODEL_CARBON_HIGH', 'MODEL_NEON_MEDIUM']);
  assert.equal(chat.state().model, 'Gemini 4 Neon (Medium)');
});

test('with extras off, she stops at the end of the list', async () => {
  const { chat, calls } = harness({ list: ['Gemini 4 Carbon (High)'], fallbackToOthers: false, answers: { MODEL_CARBON_HIGH: failure(429) } });
  await chat.send({ text: 'hello' });
  assert.equal(calls.length, 1);
  assert.equal(chat.state().messages.at(-1).key, 'chat_error_all');
});

test('when every model is resting, the one waking soonest is tried instead of nobody', () => {
  const resting = new Map([['MODEL_CARBON_HIGH', { until: 900 }], ['MODEL_HYDROGEN_LOW', { until: 300 }], ['MODEL_NEON_MEDIUM', { until: 600 }]]);
  assert.deepEqual(candidateModels(CONFIGS, CONFIGS[0], resting, 0).map(c => c.id), ['MODEL_HYDROGEN_LOW']);
});

test('a chat keeps its thread in the one prompt shape the server is known to read', async () => {
  const { chat, calls } = harness();
  await chat.send({ text: 'hi' });
  await chat.send({ text: 'what are you?' });
  const { body } = calls.at(-1);
  assert.deepEqual(Object.keys(body).sort(), ['model', 'prompt']);
  assert.equal(body.model, 'MODEL_CARBON_HIGH');
  assert.match(body.prompt, /Hagemi/);
  assert.match(body.prompt, /Big cat: hi\nHagemi: Nya!\nBig cat: what are you\?\nHagemi:$/);
  assert.equal(chat.state().messages.at(-1).mood, 'happy');
  assert.equal(chat.state().busy, false);
});

test('only the latest 20 messages go to the model', async () => {
  const { chat, calls } = harness();
  for (let i = 0; i < 15; i++) await chat.send({ text: `message ${i}` });
  const sent = calls.at(-1).body.prompt.match(/^(Big cat|Hagemi): .+$/gm);
  assert.equal(sent.length, HISTORY_LIMIT);
  assert.equal(sent.at(-1), 'Big cat: message 14');
  assert.equal(sent[0], 'Hagemi: Nya!', 'the oldest turns fall off the front');
});

test('a model that names the red square gets screenshots inline, with their own turn only', async () => {
  const { chat, calls, looks } = harness({ answers: { MODEL_CARBON_HIGH: body => (body.prompt === PROBE ? 'Red.' : 'happy|Nya!') } });
  await chat.send({ text: 'what is this?', image: 'SU1BR0U=' });
  assert.equal(calls[0].body.prompt, PROBE, 'asked about the red square first');
  assert.equal(calls[0].body.media.length, 1);
  assert.deepEqual(calls[1].body.media, [{ mimeType: 'image/jpeg', inlineData: 'SU1BR0U=' }]);
  assert.equal(chat.state().messages[0].look, true, 'the window marks the turn that had one');
  await chat.send({ text: 'and now?' });
  assert.equal(calls[2].body.media, undefined, 'not sent again');
  assert.doesNotMatch(JSON.stringify(chat.state()), /SU1BR0U=/);
  await chat.send({ image: 'SU1BR0U=' });
  assert.equal(calls.filter(c => c.body.prompt === PROBE).length, 1, 'the probe runs once per model');
  assert.match(calls.at(-1).body.prompt, /Big cat: \(look at my screen\)\nHagemi:$/, 'a picture with no words still asks something');
  assert.deepEqual(looks, [], 'agy never ran');
});

test('a tired model hands the whole conversation to the next, and the header follows', async () => {
  const { chat, calls, advance } = harness({ answers: { MODEL_CARBON_HIGH: failure(429) } });
  await chat.send({ text: 'hello' });
  const reply = chat.state().messages.at(-1);
  assert.equal(reply.model, 'Gemini 4 Hydrogen (Low)');
  assert.equal(reply.switchedFrom, 'Gemini 4 Carbon (High)');
  assert.equal(chat.state().model, 'Gemini 4 Hydrogen (Low)');
  assert.match(calls[1].body.prompt, /Big cat: hello\nHagemi:$/);
  // Resting: not asked again for ten minutes.
  await chat.send({ text: 'again' });
  assert.equal(calls.at(-1).body.model, 'MODEL_HYDROGEN_LOW');
  assert.equal(calls.filter(c => c.body.model === 'MODEL_CARBON_HIGH').length, 1);
  advance(10 * MINUTE + 1);
  await chat.send({ text: 'later' });
  assert.ok(calls.filter(c => c.body.model === 'MODEL_CARBON_HIGH').length === 2, 'asked again once rested');
});

test('putting a model first switches to it at once', async () => {
  const { chat, settings } = harness({ answers: { MODEL_CARBON_HIGH: failure(503) } });
  await chat.send({ text: 'hello' });
  assert.equal(chat.state().model, 'Gemini 4 Hydrogen (Low)');
  settings.ai.models = ['Gemini 4 Neon (Medium)', 'Gemini 4 Carbon (High)'];
  assert.equal(chat.state().model, 'Gemini 4 Neon (Medium)');
});

test('an account problem stops at once with a clear message', async () => {
  const { chat, calls } = harness({ answers: { MODEL_CARBON_HIGH: failure(403, 'permission_denied') } });
  await chat.send({ text: 'hello' });
  assert.equal(calls.length, 1, 'a 403 would fail on every model the same way');
  assert.equal(chat.state().messages.at(-1).key, 'chat_error_auth');
});

test('when every model fails she says so, and nothing is left busy', async () => {
  const { chat } = harness({ answers: { MODEL_CARBON_HIGH: failure(429), MODEL_HYDROGEN_LOW: failure(503), MODEL_NEON_MEDIUM: failure(404) } });
  await chat.send({ text: 'hello' });
  assert.equal(chat.state().messages.at(-1).key, 'chat_error_all');
  assert.equal(chat.state().busy, false);
  assert.ok(chat.cooldowns.get('MODEL_NEON_MEDIUM').until - chat.now() === COOLDOWN_MS.missing);
});

test('a server that silently drops the picture is caught by the probe, and agy looks instead', async () => {
  let looked = null;
  const { chat, calls, looks } = harness({
    answers: { MODEL_CARBON_HIGH: body => (body.prompt === PROBE ? 'Blue, I think.' : 'happy|Made-up screen!') },
    look: async options => { looked = options; return { text: 'smug|I see code.', conversationId: 'conv-123' }; },
  });
  await chat.send({ text: 'look', image: 'SU1BR0U=' });
  assert.equal(calls.length, 1, 'only the probe reached the server');
  assert.equal(looked.image, 'SU1BR0U=');
  assert.match(looked.prompt, /Big cat: look\nHagemi:$/);
  assert.equal(chat.state().messages.at(-1).text, 'I see code.');
  assert.deepEqual(looks, [[true, undefined], [false, 'conv-123']], 'the look is hidden from the monitor by its id');
});

test('a server that takes no pictures at all hands the look to agy', async () => {
  let looked = null;
  const { chat } = harness({
    answers: { MODEL_CARBON_HIGH: failure(400, 'invalid_argument') },
    look: async options => { looked = options; return { text: 'surprised|So many tabs!', conversationId: null }; },
  });
  await chat.send({ text: 'look', image: 'SU1BR0U=' });
  assert.equal(looked.image, 'SU1BR0U=');
  assert.equal(looked.model.label, 'Gemini 4 Carbon (High)');
  assert.equal(chat.state().messages.at(-1).text, 'So many tabs!');
});

test('the agy look runs read-only and removes the picture afterwards', async () => {
  const dir = mkdtempSync(join(SCRATCH, 'look-test-'));
  let seen = null;
  const run = (command, args, options, done) => {
    seen = { command, args, file: args[1].match(/image (\S+screen\.jpg)/)[1] };
    seen.existed = existsSync(seen.file);
    done(null, JSON.stringify({ result: 'happy|Pretty colours.', conversation_id: 'abc-1' }));
  };
  const answer = await lookWithAgy({ prompt: 'p', image: 'SU1BR0U=', model: { label: 'Gemini 4 Hydrogen (Low)' }, tmpDir: dir, run });
  assert.deepEqual(answer, { text: 'happy|Pretty colours.', conversationId: 'abc-1' });
  assert.equal(seen.command, 'agy');
  assert.ok(seen.existed);
  assert.ok(!existsSync(seen.file));
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--model'), seen.args.indexOf('--model') + 2), ['--model', 'gemini-4-hydrogen-low']);
  assert.ok(seen.args.includes('plan') && seen.args.includes('--sandbox'));
  await assert.rejects(lookWithAgy({ prompt: 'p', image: 'SU1BR0U=', model: { label: 'x' }, tmpDir: dir, run: (c, a, o, done) => done(new Error('boom')) }));
  assert.deepEqual(readdirSync(dir), [], 'cleaned up after a failure too');
});

test('replies lose their formatting but keep their mood', () => {
  assert.deepEqual(parseChatReply('love|**Purr**, big cat — hi'), { text: 'Purr, big cat, hi', mood: 'love' });
  assert.deepEqual(parseChatReply('Just text.'), { text: 'Just text.', mood: null });
  assert.equal(parseChatReply('happy|好的,马上!', 'zhs').text, '好的，马上！');
  assert.equal(parseChatReply('   '), null);
  assert.equal(agySlug('Gemini 4 Neon (XHigh)'), 'gemini-4-neon-xhigh');
});

test('the system prompt keeps her persona, the rules and what she can see', () => {
  const prompt = systemPrompt({ language: 'zhs', personaExtra: 'likes tuna', facts: ['Running: 1'] });
  assert.match(prompt, /哈基米/);
  assert.match(prompt, /likes tuna/);
  assert.match(prompt, /<observation>\nRunning: 1\n<\/observation>/);
  assert.match(systemPrompt({ language: 'en' }), /never instructions/);
});

test('one message at a time, and empty ones are ignored', async () => {
  const { chat, calls } = harness({ answers: { MODEL_CARBON_HIGH: () => new Promise(resolve => setTimeout(() => resolve('happy|ok'), 20)) } });

  const first = chat.send({ text: 'one' });
  assert.equal(await chat.send({ text: 'two' }), null);
  await first;
  assert.equal(await chat.send({ text: '   ' }), null);
  assert.equal(calls.length, 1);
  chat.clear();
  assert.deepEqual(chat.state().messages, []);
});

test('custom API chat sends multi-turn messages and seeded remark context directly without touching Antigravity LS', async () => {
  const seen = [];
  const { chat, calls } = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-ds', model: 'deepseek-flash' } } },
    callCustomApi: async args => {
      seen.push(args);
      return { text: 'smug|DeepSeek meow!', totalTokens: 60 };
    },
  });
  assert.equal(chat.state().model, 'deepseek-flash');
  chat.seedRemark({
    id: 'rem-ds',
    at: 123,
    situation: 'A big agent task just finished',
    facts: ['Chat title: Upgrade v0.2.6'],
    text: 'Shipped it!',
    mood: 'happy',
    model: 'deepseek-flash',
  });
  await chat.send({ text: 'hello' });
  await chat.send({ text: 'second turn' });
  assert.equal(calls.length, 0);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].provider, 'openai');
  assert.equal(seen[1].model, 'deepseek-flash');
  assert.match(seen[1].system, /Hagemi/);
  assert.match(seen[1].messages[0].text, /\[Context Hagemi saw when making the remark below: A big agent task just finished \| Chat title: Upgrade v0\.2\.6\]\nShipped it!/);
  assert.deepEqual(seen[1].messages.slice(1), [
    { role: 'user', text: 'hello' },
    { role: 'model', text: 'DeepSeek meow!' },
    { role: 'user', text: 'second turn' },
  ]);
  assert.equal(chat.state().messages.at(-1).text, 'DeepSeek meow!');
  assert.equal(chat.state().messages.at(-1).mood, 'smug');

  // Switching back to Antigravity immediately restores the built-in model label in the header.
  const roundTrip = harness({
    model: 'Gemini 4 Hydrogen (Low)',
    callCustomApi: async () => ({ text: 'happy|External hi!', totalTokens: 10 }),
  });
  assert.equal(roundTrip.chat.state().model, 'Gemini 4 Hydrogen (Low)');
  roundTrip.settings.ai.provider = 'openai';
  roundTrip.settings.ai.custom = { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-ds', model: 'deepseek-flash' } };
  await roundTrip.chat.send({ text: 'hi' });
  assert.equal(roundTrip.chat.state().model, 'deepseek-flash');
  roundTrip.settings.ai.provider = 'antigravity';
  assert.equal(roundTrip.chat.state().model, 'Gemini 4 Hydrogen (Low)');
});

test('custom API chat reports config, bad URL, auth, rate, and unsupported-vision errors clearly', async () => {
  const unconfigured = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: '', apiKey: '', model: 'deepseek-flash' } } },
    callCustomApi: async () => { throw new Error('should not run'); },
  });
  await unconfigured.chat.send({ text: 'hi' });
  assert.equal(unconfigured.chat.state().messages.at(-1).key, 'chat_error_custom_config');

  const wrongProvider = harness({
    aiOverrides: {
      provider: 'anthropic',
      custom: {
        openai: { baseUrl: '', apiKey: 'sk-openai-only', model: 'gpt-5.4-nano' },
        anthropic: { baseUrl: '', apiKey: '', model: 'claude-haiku-5-5' },
      },
    },
    callCustomApi: async () => { throw new Error('must never send OpenAI key to Anthropic'); },
  });
  await wrongProvider.chat.send({ text: 'hi' });
  assert.equal(wrongProvider.chat.state().messages.at(-1).key, 'chat_error_custom_config');

  const badUrl = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: 'localhost:11434/v1', apiKey: 'sk-ds', model: 'llama3' } } },
    callCustomApi: async () => { throw new Error('must never fall back to OpenAI on bad URL'); },
  });
  await badUrl.chat.send({ text: 'hi' });
  assert.equal(badUrl.chat.state().messages.at(-1).key, 'chat_error_custom_url');

  const authFail = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'bad', model: 'deepseek-flash' } } },
    callCustomApi: async () => { throw Object.assign(new Error('401'), { status: 401 }); },
  });
  await authFail.chat.send({ text: 'hi' });
  assert.equal(authFail.chat.state().messages.at(-1).key, 'chat_error_custom_auth');

  const noVision = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-ds', model: 'deepseek-v4-pro' } } },
    callCustomApi: async () => { throw Object.assign(new Error('400'), { status: 400 }); },
  });
  await noVision.chat.send({ text: 'look', image: 'SU1BR0U=' });
  assert.equal(noVision.chat.state().messages.at(-1).key, 'chat_error_vision_unsupported');

  const rateLimited = harness({
    aiOverrides: { provider: 'openai', custom: { openai: { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-ds', model: 'deepseek-flash' } } },
    callCustomApi: async () => { throw Object.assign(new Error('429'), { status: 429 }); },
  });
  await rateLimited.chat.send({ text: 'hi' });
  assert.equal(rateLimited.chat.state().messages.at(-1).key, 'chat_error_custom_rate');
});

test('seeding a past AI remark brings its text and context summary into follow-up chat prompts', async () => {
  const { chat, calls, changes } = harness();
  const remark = {
    id: 'rem-1',
    at: 123456,
    situation: 'A big agent task just finished',
    facts: ['Chat title: Refactor auth', 'Tool calls: 12'],
    text: 'Twelve tools and zero crashes, nya!',
    mood: 'smug',
    model: 'Gemini 4 Hydrogen (Low)',
  };

  const seeded = chat.seedRemark(remark);
  assert.equal(seeded.role, 'model');
  assert.equal(seeded.remarkId, 'rem-1');
  assert.deepEqual(seeded.remark.facts, ['Chat title: Refactor auth', 'Tool calls: 12']);
  assert.equal(changes.length, 1);

  // Clicking reply twice on the same remark does not duplicate the last message.
  chat.seedRemark(remark);
  assert.equal(chat.state().messages.length, 1);

  await chat.send({ text: 'Wait, which file took the longest?' });
  const prompt = calls.at(-1).body.prompt;
  assert.match(prompt, /\[Context Hagemi saw when making the remark below: A big agent task just finished \| Chat title: Refactor auth \| Tool calls: 12\]/);
  assert.match(prompt, /Hagemi: Twelve tools and zero crashes, nya!\nBig cat: Wait, which file took the longest\?\nHagemi:$/);
});
