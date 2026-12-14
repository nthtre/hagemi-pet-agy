import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UI } from '../sidecars/pet/lib/lines.mjs';
import { agentsValue, compactTokens, parseCall, SessionStats, sessionRows, summarizeCalls } from '../sidecars/pet/lib/stats.mjs';

// The shape GetCascadeTrajectoryGeneratorMetadata returns, minus the prompts it repeats per call.
const entry = ({
  model = 'Gemini 4 Hydrogen (High)', output = 100, ttft = '2.5s', stream = '0.2s',
  used = 200000, max = 512000, stepIndices = [1], checkpointIndex, breakdown,
} = {}) => ({
  stepIndices,
  chatModel: {
    modelDisplayName: model, timeToFirstToken: ttft, streamingDuration: stream, systemPrompt: 'x'.repeat(50),
    usage: { inputTokens: '3000', outputTokens: String(output), cacheReadTokens: '190000' },
    chatStartMetadata: {
      ...(checkpointIndex != null ? { checkpointIndex } : {}),
      contextWindowMetadata: {
        estimatedTokensUsed: used, maxContextTokens: max,
        ...(breakdown ? { tokenBreakdown: { groups: breakdown } } : {}),
      },
    },
  },
});

test('a model call is read down to a few numbers', () => {
  assert.deepEqual(parseCall(entry({ output: 1369, ttft: '7.472507200s', stream: '5.412256400s', used: 239050 })), {
    model: 'Gemini 4 Hydrogen (High)', output: 1369, ttft: 7.4725072, stream: 5.4122564,
    contextUsed: 239050, contextMax: 512000, checkpointIndex: null, lastStep: 1, fixedTokens: null,
  });
  const withBreakdown = parseCall(entry({
    checkpointIndex: 1, stepIndices: [10, 12],
    breakdown: [
      { type: 'TOKEN_TYPE_SYSTEM_PROMPT', numTokens: 12000 },
      { type: 'TOKEN_TYPE_TOOLS', numTokens: 18000 },
      { type: 'TOKEN_TYPE_CHAT_MESSAGES', numTokens: 209050 },
    ],
  }));
  assert.equal(withBreakdown.checkpointIndex, 1);
  assert.equal(withBreakdown.lastStep, 12);
  assert.equal(withBreakdown.fixedTokens, 30000);
  assert.equal(parseCall({ stepIndices: [3] }), null, 'entries without a chat model are skipped');
  const sparse = parseCall({ chatModel: {} });
  assert.equal(sparse.ttft, null);
  assert.equal(sparse.contextMax, null);
});

test('speed only counts calls that streamed long enough to time', () => {
  const calls = [
    parseCall(entry({ output: 211, stream: '0.11s' })), // a tool call delivered in one burst
    parseCall(entry({ output: 1000, stream: '4s' })),
    parseCall(entry({ output: 600, stream: '2s' })),
  ];
  assert.equal(summarizeCalls(calls).speed, 1600 / 6);
  assert.equal(summarizeCalls([parseCall(entry({ stream: '0.1s' }))]).speed, null, 'nothing measurable is a dash, not a guess');
});

test('time to first token is the median, so one slow start does not dominate', () => {
  const calls = ['2s', '3s', '48s'].map(ttft => parseCall(entry({ ttft })));
  assert.equal(summarizeCalls(calls).ttft, 3);
  assert.equal(summarizeCalls(calls.slice(0, 2)).ttft, 2.5);
  assert.equal(summarizeCalls([]), null);
});

test('context comes from the latest call that reported it', () => {
  const calls = [parseCall(entry({ used: 100000 })), parseCall(entry({ used: 120000, model: 'Gemini 4 Carbon (Medium)' })), parseCall({ chatModel: {} })];
  const summary = summarizeCalls(calls);
  assert.equal(summary.contextUsed, 120000);
  assert.equal(summary.model, 'Gemini 4 Carbon (Medium)');
});

function fakeServer(total) {
  const calls = [];
  const ls = {
    call: async (method, body) => {
      assert.equal(method, 'GetCascadeTrajectoryGeneratorMetadata');
      calls.push(body.generatorMetadataOffset);
      return { generatorMetadata: Array.from({ length: Math.max(0, total.value - body.generatorMetadataOffset) }, (_, i) => entry({ output: body.generatorMetadataOffset + i })) };
    },
  };
  return { ls, calls };
}

test('the first look reads only the end of a long record', async () => {
  const total = { value: 61 };
  const { ls, calls } = fakeServer(total);
  let now = 0;
  const stats = new SessionStats({ ls, now: () => now });
  const summary = await stats.refresh({ id: 'a', steps: 165 });
  assert.ok(summary);
  assert.ok(calls.every(offset => offset > 0), `never asked for the whole record: ${calls}`);
  assert.equal(stats.entries.get('a').offset, 61);
  assert.ok(stats.entries.get('a').calls.length <= 12);

  // Later looks ask only for what is new, and only once the step count moves.
  calls.length = 0;
  await stats.refresh({ id: 'a', steps: 165 });
  assert.deepEqual(calls, []);
  total.value = 63;
  now += 5000;
  await stats.refresh({ id: 'a', steps: 168 });
  assert.deepEqual(calls, [61]);
  assert.equal(stats.entries.get('a').offset, 63);
});

test('a short record is read from the start', async () => {
  const { ls, calls } = fakeServer({ value: 2 });
  const stats = new SessionStats({ ls });
  await stats.refresh({ id: 'a', steps: 3 });
  assert.equal(stats.entries.get('a').offset, 2);
  assert.equal(calls.at(-1), 0);
});

test('a rewound conversation is read again', async () => {
  const total = { value: 30 };
  const { ls } = fakeServer(total);
  const stats = new SessionStats({ ls, minIntervalMs: 0 });
  await stats.refresh({ id: 'a', steps: 80 });
  total.value = 10;
  await stats.refresh({ id: 'a', steps: 25 });
  assert.equal(stats.entries.get('a').offset, 10);
});

test('no focus, no stats', async () => {
  const stats = new SessionStats({ ls: { call: async () => assert.fail('nothing to ask') } });
  assert.equal(await stats.refresh(null), null);
});

test('status rows stay compact: a heading, a meter and one row of figures', () => {
  const strings = UI.en;
  const rows = sessionRows({ model: 'Gemini 4 Hydrogen (High)', contextUsed: 239050, contextMax: 512000, speed: 253.4, ttft: 2.94, }, { turnSteps: 12 }, strings);
  assert.deepEqual(rows.map(row => row.kind || 'row'), ['head', 'row', 'tiles']);
  assert.equal(rows[0].label, 'Gemini 4 Hydrogen (High)');
  assert.equal(rows[1].value, '239k / 512k');
  assert.equal(rows[1].tone, 'info');
  assert.deepEqual(rows[2].tiles.map(tile => tile.value), ['253', '2.9s', '12']);
  assert.ok(rows[2].tiles.every(tile => tile.label), 'every figure says what it is');

  const full = sessionRows({ model: '', contextUsed: 480000, contextMax: 512000, speed: null, ttft: 12.4 }, null, strings);
  assert.equal(full[0].label, strings.hud_chat);
  assert.equal(full[1].tone, 'bad');
  assert.deepEqual(full[2].tiles.map(tile => tile.value), ['—', '12s', '—']);
  assert.deepEqual(sessionRows(null, null, strings), []);
  const unsized = sessionRows({ model: 'x', speed: 1, ttft: 1 }, { turnSteps: 0 }, UI.zhs, 'zhs');
  assert.deepEqual(unsized.map(row => row.kind || 'row'), ['head', 'tiles'], 'no meter without a context size');
  assert.equal(unsized[1].tiles[1].value, '1.0 秒');
});

test('token counts are short', () => {
  assert.deepEqual([0, 950, 9500, 10000, 239050, 512000, 1048576, 2500000].map(compactTokens), ['0', '950', '9.5k', '10k', '239k', '512k', '1M', '2.5M']);
});

test('the agents row says how long the longest turn has run', () => {
  const strings = UI.en;
  assert.equal(agentsValue({ running: 1, subagents: 0, longestRunMs: 30000 }, strings), '1 running');
  assert.equal(agentsValue({ running: 1, subagents: 0, longestRunMs: 4 * 60000 }, strings), '1 running · 4m');
  assert.equal(agentsValue({ running: 0, subagents: 0, longestRunMs: 0 }, strings), strings.hud_idle);
});

test('a compaction newer than the last model call replaces stale context with a post-compaction estimate', () => {
  const calls = [parseCall(entry({
    used: 310000, max: 512000, stepIndices: [40], checkpointIndex: 0,
    breakdown: [
      { type: 'TOKEN_TYPE_SYSTEM_PROMPT', numTokens: 15000 },
      { type: 'TOKEN_TYPE_TOOLS', numTokens: 17000 },
      { type: 'TOKEN_TYPE_CHAT_MESSAGES', numTokens: 278000 },
    ],
  }))];
  const afterCompact = summarizeCalls(calls, {
    compaction: { stepIndex: 42, checkpointIndex: 1, summaryTokens: 10000, postTokens: 500 },
  });
  assert.equal(afterCompact.contextUsed, 42500);
  assert.equal(afterCompact.contextMax, 512000, 'the limit stays what the app reports for the call');
  assert.equal(afterCompact.contextEstimated, true);
  const rows = sessionRows(afterCompact, { turnSteps: 0 }, UI.en);
  assert.equal(rows[1].value, '~43k / 512k');

  // Once a later model call covers that checkpoint, the exact reading takes over again.
  calls.push(parseCall(entry({ used: 48000, max: 512000, stepIndices: [44], checkpointIndex: 1 })));
  const measured = summarizeCalls(calls, {
    compaction: { stepIndex: 42, checkpointIndex: 1, summaryTokens: 10000, postTokens: 500 },
  });
  assert.equal(measured.contextUsed, 48000);
  assert.equal(measured.contextEstimated, false);
});

test('SessionStats detects an already-compacted idle conversation', async () => {
  const calls = [];
  const ls = {
    call: async (method, body) => {
      calls.push(method);
      if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
        if (body.generatorMetadataOffset > 0) return { generatorMetadata: [] };
        return {
          generatorMetadata: [entry({
            used: 320000, max: 512000, stepIndices: [10], checkpointIndex: 0,
            breakdown: [
              { type: 'TOKEN_TYPE_SYSTEM_PROMPT', numTokens: 20000 },
              { type: 'TOKEN_TYPE_CHAT_MESSAGES', numTokens: 300000 },
            ],
          })],
        };
      }
      if (method === 'GetCascadeTrajectorySteps') {
        return {
          steps: [
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', stepIndex: 10 },
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', stepIndex: 11, userInput: { userResponse: '/compact' } },
            {
              type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_DONE', stepIndex: 12,
              checkpoint: { checkpointIndex: 1, sessionSummary: 'x'.repeat(4000) },
              metadata: { retryInfos: [{ usage: { responseOutputTokens: '8000' } }] },
            },
          ],
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const stats = new SessionStats({ ls, checkCompaction: true });
  const summary = await stats.refresh({ id: 'idle-compacted', steps: 13 });
  assert.equal(summary.contextUsed, 28000);
  assert.equal(summary.contextMax, 512000);
  assert.equal(summary.contextEstimated, true);
  assert.ok(calls.includes('GetCascadeTrajectorySteps'));
});

test('SessionStats trusts the monitor when it saw no pending compaction', async () => {
  const calls = [];
  const ls = {
    call: async (method, body) => {
      calls.push(method);
      if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
        if (body.generatorMetadataOffset > 0) return { generatorMetadata: [] };
        return { generatorMetadata: [entry({ used: 50000, max: 512000, stepIndices: [10] })] };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const stats = new SessionStats({ ls, checkCompaction: true });
  // Trailing tool steps after the last model call, the case that used to fetch the tail every refresh.
  const summary = await stats.refresh({ id: 'busy', steps: 20, compaction: null });
  assert.equal(summary.contextUsed, 50000);
  assert.equal(summary.contextEstimated, false);
  assert.ok(!calls.includes('GetCascadeTrajectorySteps'));
});
