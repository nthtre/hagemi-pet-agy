import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffConversations, findPendingCompaction, Monitor, parseConversations, StepTail, toolCategory } from '../sidecars/pet/lib/monitor.mjs';

const summary = (status, extra = {}) => ({
  status: `CASCADE_RUN_STATUS_${status}`, stepCount: 3, lastModifiedTime: '2026-11-03T08:00:00Z', lastUserInputTime: '2026-11-03T08:00:00Z',
  annotations: { title: 'Fix the bug' }, latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL', ...extra,
});
const parse = map => parseConversations({ trajectorySummaries: map });

const apiStep = (type, fields = {}, { status = 'DONE', createdAt = '2026-11-03T08:00:00Z', modelUsage } = {}) => ({
  type: `CORTEX_STEP_TYPE_${type}`,
  status: `CORTEX_STEP_STATUS_${status}`,
  metadata: { createdAt, ...(modelUsage ? { modelUsage } : {}) },
  ...fields,
});

const userStep = (text, extra = {}) => apiStep('USER_INPUT', {
  userInput: { items: [{ text }], userResponse: text },
}, extra);

const compactStep = (extra = {}) => apiStep('USER_INPUT', {
  userInput: {
    items: [{ item: { slashCommand: { info: { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM' } } } }, { text: ' ' }],
    userResponse: '/compact ',
  },
}, extra);

const plannerStep = ({ tools = [], response = '', inputTokens = 0, cacheReadTokens = 0 } = {}, extra = {}) => apiStep('PLANNER_RESPONSE', {
  plannerResponse: {
    ...(response ? { response, modifiedResponse: response } : {}),
    ...(tools.length ? { toolCalls: tools.map(name => ({ name })) } : {}),
  },
}, {
  ...extra,
  ...(inputTokens || cacheReadTokens ? { modelUsage: { inputTokens: String(inputTokens), cacheReadTokens: String(cacheReadTokens) } } : {}),
});

function fakeStepServer(stepsById) {
  const offsets = [];
  const ls = {
    call: async (method, body) => {
      assert.equal(method, 'GetCascadeTrajectorySteps');
      offsets.push({ id: body.cascadeId, stepOffset: body.stepOffset });
      const list = stepsById[body.cascadeId];
      if (!list) throw Object.assign(new Error('GetCascadeTrajectorySteps returned 404'), { status: 404, code: 'not_found' });
      const slice = list.slice(body.stepOffset || 0);
      return slice.length ? { steps: slice } : {};
    },
  };
  return { ls, offsets };
}

test('parseConversations normalizes the server shape', () => {
  const list = parse({
    a: summary('RUNNING'),
    b: summary('IDLE', { trajectoryMetadata: { parentConversationId: 'a' } }),
    c: summary('BUSY', { waitingSteps: [{}] }),
    d: summary('CANCELING'),
  });
  assert.equal(list.get('a').status, 'running');
  assert.equal(list.get('a').title, 'Fix the bug');
  assert.equal(list.get('a').termination, 'NO_TOOL_CALL');
  assert.equal(list.get('b').status, 'idle');
  assert.equal(list.get('b').parentId, 'a');
  assert.equal(list.get('c').waiting, true);
  assert.equal(list.get('d').status, 'running');
});

test('a malformed response is an empty list, not a crash', () => {
  assert.equal(parseConversations(null).size, 0);
  assert.equal(parseConversations({ trajectorySummaries: {} }).size, 0);
});

test('the first poll is only a baseline', () => {
  assert.deepEqual(diffConversations(null, parse({ a: summary('RUNNING') }), Date.now()), []);
});

test('turns start and end', () => {
  const idle = parse({ a: summary('IDLE') }), running = parse({ a: summary('RUNNING', { stepCount: 3 }) });
  const finished = parse({ a: summary('IDLE', { stepCount: 9 }) });
  assert.deepEqual(diffConversations(idle, running, 0).map(e => e.type), ['turn_start']);
  const [end] = diffConversations(running, finished, 0);
  assert.equal(end.type, 'turn_end');
  assert.equal(end.steps, 6);
});

test('a brand new running conversation counts as a start', () => {
  const [event] = diffConversations(parse({}), parse({ a: summary('RUNNING') }), 0);
  assert.equal(event.type, 'turn_start');
  assert.equal(event.fresh, true);
});

test('subagents report separately from turns', () => {
  const child = status => summary(status, { trajectoryMetadata: { parentConversationId: 'a' } });
  const types = (before, after) => diffConversations(parse(before), parse(after), 0).map(e => e.type);
  assert.deepEqual(types({ a: summary('RUNNING') }, { a: summary('RUNNING'), s: child('RUNNING') }), ['subagent_start']);
  assert.deepEqual(types({ a: summary('RUNNING'), s: child('RUNNING') }, { a: summary('RUNNING'), s: child('IDLE') }), ['subagent_done']);
});

test('tools map to what she should be doing', () => {
  assert.equal(toolCategory('read_file'), 'reading');
  assert.equal(toolCategory('edit_file'), 'writing');
  assert.equal(toolCategory('run_command'), 'running');
  assert.equal(toolCategory('search_web'), 'searching');
  assert.equal(toolCategory('generate_image'), 'drawing');
  assert.equal(toolCategory('invoke_subagent'), 'delegating');
  assert.equal(toolCategory('manage_task'), null);
  // Unknown tools are guessed from their name rather than ignored.
  assert.equal(toolCategory('browser_click_thing'), 'searching');
  assert.equal(toolCategory('call_mcp_tool'), 'running');
});

test('the step tail reports only what is new', async () => {
  const steps = [userStep('fix it')];
  const { ls, offsets } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a');
  assert.deepEqual(await tail.read(), [], 'catching up on the first read reports nothing');
  assert.equal(tail.lastUserText, 'fix it');
  assert.equal(tail.offset, 1);

  steps.push(plannerStep({ tools: ['read_file', 'manage_task'], inputTokens: 1200, cacheReadTokens: 230000 }));
  const events = await tail.read();
  assert.deepEqual(events.map(e => e.name), ['read_file']);
  assert.equal(tail.toolCount, 1);
  assert.equal(tail.contextTokens, 231200, 'the context counts cached input too, not just the part the cache missed');
  assert.equal(offsets.at(-1).stepOffset, 1);

  steps.push(plannerStep({ response: 'all done' }));
  await tail.read();
  assert.equal(tail.lastAgentText, 'all done');

  steps.push(apiStep('ERROR_MESSAGE', { errorMessage: { error: {} } }, { status: 'DONE' }));
  assert.deepEqual((await tail.read()).map(e => e.type), ['step_error']);
  assert.equal(tail.errors, 1);
  assert.deepEqual(await tail.read(), []);

  steps.push(apiStep('RUN_COMMAND', {}, { status: 'ERROR' }));
  assert.deepEqual((await tail.read()).map(e => e.type), ['step_error']);
  assert.equal(tail.errors, 2);
});

test('a turn that started after she arrived reports from its first step', async () => {
  const steps = [
    plannerStep({ tools: ['read_file'] }, { createdAt: '2026-11-03T07:00:00Z' }),
    plannerStep({ tools: ['run_command'] }, { createdAt: '2026-11-03T08:00:00Z' }),
  ];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a', { since: Date.parse('2026-11-03T07:59:00Z') });
  assert.deepEqual((await tail.read()).map(e => e.name), ['run_command']);
});

test('in-progress steps wait until final without duplicating or missing transitions', async () => {
  const steps = [
    userStep('run tests'),
    apiStep('PLANNER_RESPONSE', {}, { status: 'RUNNING' }),
  ];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a', { since: 0 });
  assert.deepEqual(await tail.read(), []);
  assert.equal(tail.offset, 1, 'waits at the running step');

  // The planner step finishes with a tool call, and the command step starts running.
  steps[1] = plannerStep({ tools: ['run_command'], inputTokens: 500, cacheReadTokens: 10000 });
  steps.push(apiStep('GENERIC', {}, { status: 'RUNNING' }));
  assert.deepEqual((await tail.read()).map(e => e.name), ['run_command']);
  assert.equal(tail.contextTokens, 10500);
  assert.equal(tail.offset, 2, 'advanced past the finished planner step, waiting on the running command');

  // While the background command is still running, a later step finishes.
  steps.push(plannerStep({ response: 'Waiting for command.' }));
  assert.deepEqual(await tail.read(), []);
  assert.equal(tail.lastAgentText, 'Waiting for command.');
  assert.equal(tail.offset, 2);

  // Reading again does not re-ingest step 3, and when step 2 fails it is caught and offset catches up.
  assert.deepEqual(await tail.read(), []);
  steps[2] = apiStep('RUN_COMMAND', {}, { status: 'ERROR' });
  assert.deepEqual((await tail.read()).map(e => e.type), ['step_error']);
  assert.equal(tail.offset, 4);
  assert.equal(tail.seen.size, 0);
});

test('a long-lived background step does not pin the offset past a few steps', async () => {
  const steps = [apiStep('RUN_COMMAND', {}, { status: 'RUNNING' })];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a', { since: 0 });
  await tail.read();
  assert.equal(tail.offset, 0);

  for (let i = 0; i < 5; i++) steps.push(apiStep('VIEW_FILE'));
  await tail.read();
  assert.equal(tail.offset, 0, 'still tracks the running step within the lag window');

  steps.push(apiStep('VIEW_FILE'), apiStep('VIEW_FILE'));
  await tail.read();
  assert.equal(tail.offset, 8, 'drops the lingering running step past the cap and drains already-seen steps');
  assert.equal(tail.seen.size, 0);
});

test('unexpected step fetch failures log once and recover, while not_found stays quiet', async () => {
  const logged = [];
  let mode = 'unimplemented';
  const ls = {
    call: async method => {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: { a: summary('RUNNING', { stepCount: 1 }) } };
      if (mode === 'unimplemented') throw Object.assign(new Error('GetCascadeTrajectorySteps returned 404'), { status: 404, code: 'unimplemented' });
      if (mode === 'not_found') throw Object.assign(new Error('GetCascadeTrajectorySteps returned 404'), { status: 404, code: 'not_found' });
      return { steps: [userStep('hi')] };
    },
  };
  const monitor = new Monitor({ ls, onEvent() {}, log: msg => logged.push(msg) });
  await monitor.poll();
  await monitor.poll();
  assert.equal(logged.length, 1, 'logs a broken RPC once instead of spamming every poll');
  assert.match(logged[0], /steps:/);

  mode = 'ok';
  await monitor.poll();
  mode = 'not_found';
  await monitor.poll();
  assert.equal(logged.length, 1, 'a missing trajectory stays quiet');

  mode = 'unimplemented';
  await monitor.poll();
  assert.equal(logged.length, 2, 'a later failure after recovery is logged again');
});

test('userInputText spaces structured mentions when falling back to items', async () => {
  const steps = [apiStep('USER_INPUT', {
    userInput: {
      items: [
        { item: { slashCommand: { info: { name: 'swarm' } } } },
        { text: 'follow' },
        { item: { conversation: { title: 'Design Spec' } } },
        { text: 'now' },
      ],
    },
  })];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a');
  await tail.read();
  assert.equal(tail.lastUserText, '/swarm follow Design Spec now');
});

test('a rewound conversation re-anchors, while a one-step summary lag does not', async () => {
  const steps = [userStep('first'), plannerStep({ tools: ['read_file'] }), plannerStep({ response: 'done' })];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a');
  await tail.read(2);
  assert.equal(tail.offset, 3);

  // Summary stepCount still at 2 (same as lastKnownSteps): not a rewind.
  assert.deepEqual(await tail.read(2), []);
  assert.equal(tail.offset, 3);

  // Real rewind: conversation shrinks to 1 step and starts a fresh tool call.
  steps.length = 1;
  steps.push(plannerStep({ tools: ['edit_file'] }, { createdAt: '2026-11-03T08:01:00Z' }));
  const events = await tail.read(1, Date.parse('2026-11-03T08:00:30Z'));
  assert.deepEqual(events.map(e => e.name), ['edit_file']);
  assert.equal(tail.offset, 2);
});

test('a missing conversation is quiet and does not prime early', async () => {
  const stepsById = {};
  const { ls } = fakeStepServer(stepsById);
  const tail = new StepTail(ls, 'missing');
  assert.deepEqual(await tail.read(), []);
  assert.equal(tail.primed, false);

  stepsById.missing = [plannerStep({ tools: ['read_file'] })];
  assert.deepEqual(await tail.read(), [], 'first successful read still acts as baseline');
  assert.equal(tail.primed, true);
});

test('the monitor reports facts from a poll', async () => {
  let now = 1_000_000;
  const events = [];
  const responses = [
    { trajectorySummaries: { a: summary('IDLE') } },
    { trajectorySummaries: { a: summary('RUNNING'), s: summary('RUNNING', { trajectoryMetadata: { parentConversationId: 'a' } }) } },
  ];
  const fakeTail = { read: async () => [{ type: 'tool', name: 'edit_file', category: 'writing' }], toolCount: 1, contextTokens: 0, lastTool: 'edit_file' };
  const monitor = new Monitor({ ls: { call: async () => responses.shift() }, onEvent: e => events.push(e), now: () => now, tailFactory: () => fakeTail });
  await monitor.poll();
  now += 2500;
  await monitor.poll();
  const facts = monitor.facts();
  assert.equal(facts.running, 1);
  assert.equal(facts.subagents, 1);
  assert.equal(facts.category, 'writing');
  assert.ok(events.some(e => e.type === 'turn_start'));
  assert.ok(events.some(e => e.type === 'subagent_start'));
  // A tool category goes stale so a long model turn reads as thinking again.
  now += 20000;
  assert.equal(monitor.facts().category, null);
});

test('waiting on the user shows up in the facts', async () => {
  const response = { trajectorySummaries: { a: summary('RUNNING', { waitingSteps: [{}] }) } };
  const monitor = new Monitor({ ls: { call: async () => response }, onEvent() {}, tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  assert.equal(monitor.facts().waiting, true);
});

test('the status panel follows the chat you last opened or typed in, not an agent running elsewhere', async () => {
  const at = time => `2026-11-03T08:${time}:00Z`;
  const responses = [
    { trajectorySummaries: {
      old: summary('IDLE', { stepCount: 40, lastModifiedTime: at('10'), annotations: { title: 'old', lastUserViewTime: at('50') }, lastUserInputStepIndex: 30 }),
      recent: summary('IDLE', { stepCount: 9, lastModifiedTime: at('20'), annotations: { title: 'recent' } }),
      child: summary('IDLE', { lastModifiedTime: at('59'), trajectoryMetadata: { parentConversationId: 'recent' } }),
    } },
    { trajectorySummaries: {
      old: summary('IDLE', { stepCount: 40, lastModifiedTime: at('10'), annotations: { title: 'old', lastUserViewTime: at('50') } }),
      recent: summary('RUNNING', { stepCount: 14, lastModifiedTime: at('55'), lastUserInputStepIndex: 9 }),
    } },
    { trajectorySummaries: {
      old: summary('IDLE', { stepCount: 40, lastModifiedTime: at('10'), annotations: { title: 'old', lastUserViewTime: at('50') } }),
      recent: summary('RUNNING', { stepCount: 14, lastModifiedTime: at('56'), lastUserInputTime: at('56'), lastUserInputStepIndex: 9 }),
    } },
    { trajectorySummaries: {
      old: summary('IDLE', { stepCount: 40, lastModifiedTime: at('10'), annotations: { title: 'old', lastUserViewTime: at('58') } }),
      recent: summary('RUNNING', { stepCount: 15, lastModifiedTime: at('59'), lastUserInputTime: at('56'), lastUserInputStepIndex: 9 }),
    } },
  ];
  const monitor = new Monitor({ ls: { call: async () => responses.shift() }, onEvent() {}, tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  assert.deepEqual(monitor.facts().focus, { id: 'old', steps: 40, turnSteps: 9, running: false, compaction: null }, 'viewed after the other one changed, subagents never count');
  await monitor.poll();
  assert.equal(monitor.facts().focus.id, 'old', 'an agent working in another tab does not take the panel');
  await monitor.poll();
  assert.deepEqual(monitor.facts().focus, { id: 'recent', steps: 14, turnSteps: 4, running: true, compaction: null }, 'typing in a tab means you are looking at it');
  await monitor.poll();
  assert.equal(monitor.facts().focus.id, 'old', 'switching back to a tab moves the panel with you');
});

test('the side pane in view pins the panel to its conversation', async () => {
  const response = { trajectorySummaries: {
    a: summary('IDLE', { stepCount: 12, annotations: { lastUserViewTime: '2026-11-03T08:10:00Z' } }),
    b: summary('RUNNING', { stepCount: 40, annotations: { lastUserViewTime: '2026-11-03T08:50:00Z' } }),
  } };
  const emitted = [];
  const monitor = new Monitor({ ls: { call: async () => response }, onEvent() {}, onFacts: f => emitted.push(f), tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  assert.equal(monitor.facts().focus.id, 'b');
  monitor.setHostFocus('a');
  assert.equal(monitor.facts().focus.id, 'a');
  assert.equal(emitted.at(-1).focus.id, 'a', 'a change is pushed at once');
  monitor.setHostFocus('');
  assert.equal(monitor.facts().focus, null, 'a blank new chat shows no other chat');
  monitor.setHostFocus('not-listed-yet');
  assert.equal(monitor.facts().focus.id, 'b', 'a conversation not listed yet falls back to view times');
  monitor.setHostFocus(undefined);
  assert.equal(monitor.facts().focus.id, 'b');
});

test('without view or input times, the running chat is shown', async () => {
  const response = { trajectorySummaries: {
    a: summary('IDLE', { lastModifiedTime: '2026-11-03T08:30:00Z', lastUserInputTime: '' }),
    b: summary('RUNNING', { lastModifiedTime: '2026-11-03T08:10:00Z', lastUserInputTime: '' }),
  } };
  const monitor = new Monitor({ ls: { call: async () => response }, onEvent() {}, tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  assert.equal(monitor.facts().focus.id, 'b');
});

test('no conversations, no focus', async () => {
  const monitor = new Monitor({ ls: { call: async () => ({ trajectorySummaries: {} }) }, onEvent() {} });
  await monitor.poll();
  assert.equal(monitor.facts().focus, null);
});

test('first attach on a long conversation never fetches from step 0', async () => {
  const seenOffsets = [];
  const ls = {
    call: async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            near: summary('RUNNING', { stepCount: 5000, lastUserInputStepIndex: 4985 }),
            far: summary('RUNNING', { stepCount: 5000, lastUserInputStepIndex: 4200 }),
          },
        };
      }
      seenOffsets.push({ id: body.cascadeId, offset: body.stepOffset });
      return { steps: [userStep('hello'), plannerStep({ tools: ['read_file'] })] };
    },
  };
  const events = [];
  const monitor = new Monitor({ ls, onEvent: e => events.push(e) });
  await monitor.poll();
  assert.deepEqual(seenOffsets, [
    { id: 'near', offset: 4985 },
    { id: 'far', offset: 4960 },
  ]);
  assert.deepEqual(events, [], 'first poll warms up state without firing historical events');
});

test('/compact is reported as it starts, and once per turn', async () => {
  const steps = [apiStep('SYSTEM_MESSAGE')];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a');
  await tail.read();

  // Structured slashCommand item (as Antigravity UI sends).
  steps.push(compactStep());
  assert.deepEqual((await tail.read()).map(e => `${e.type}:${e.phase}`), ['compact:start']);
  steps.push(apiStep('CHECKPOINT'));
  assert.deepEqual(await tail.read(), [], 'the checkpoint that finishes it says nothing new');
  assert.equal(tail.turnCompacted, true);
  assert.equal(tail.toolCount, 0);

  // Plain-text /compact also triggers start.
  steps.push(userStep('/compact focus on tests'));
  assert.deepEqual((await tail.read()).map(e => `${e.type}:${e.phase}`), ['compact:start']);
  steps.push(apiStep('CHECKPOINT'));
  assert.deepEqual(await tail.read(), []);

  // The agent compacting by itself mid-turn is reported when the checkpoint lands.
  steps.push(userStep('refactor everything'));
  steps.push(apiStep('CHECKPOINT'), apiStep('CHECKPOINT'));
  assert.deepEqual((await tail.read()).map(e => `${e.type}:${e.phase}`), ['compact:auto']);

  // A request that merely mentions it is not the command.
  steps.push(userStep('what does /compact do?'));
  assert.deepEqual(await tail.read(), []);

  // A cleared ERROR_MESSAGE from old history is ignored, while an active one counts.
  steps.push(apiStep('ERROR_MESSAGE', {}, { status: 'CLEARED' }));
  assert.deepEqual(await tail.read(), []);
  assert.equal(tail.errors, 0);
});

function mockMonitorServer(responses, stepsById) {
  return {
    call: async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') return responses.shift();
      if (method === 'GetCascadeTrajectorySteps') {
        const list = stepsById[body.cascadeId] || [];
        const slice = list.slice(body.stepOffset || 0);
        return slice.length ? { steps: slice } : {};
      }
      throw new Error(`unexpected method: ${method}`);
    },
  };
}

test('a /compact that starts and finishes between two polls is still caught', async () => {
  const now = Date.parse('2026-11-03T08:00:05Z');
  const steps = [
    userStep('earlier', { createdAt: '2026-11-03T07:00:00Z' }),
    plannerStep({ response: 'earlier reply' }, { createdAt: '2026-11-03T07:00:01Z' }),
    apiStep('SYSTEM_MESSAGE', {}, { createdAt: '2026-11-03T07:00:02Z' }),
  ];
  const responses = [
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 3 }) } },
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 5, lastModifiedTime: '2026-11-03T08:00:04Z' }) } },
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 5, lastModifiedTime: '2026-11-03T08:00:04Z' }) } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: mockMonitorServer(responses, { a: steps }), onEvent: e => events.push(e), now: () => now });
  await monitor.poll();
  steps.push(
    compactStep({ createdAt: '2026-11-03T08:00:03Z' }),
    apiStep('CHECKPOINT', {}, { createdAt: '2026-11-03T08:00:04Z' }),
  );
  await monitor.poll();
  assert.deepEqual(events.map(e => e.type), ['compact']);
  await monitor.poll();
  assert.equal(events.length, 1, 'not reported again by the next poll');
});

test('a turn that only compacted ends without stomping the suitcase', async () => {
  let now = Date.parse('2026-11-03T08:00:00Z');
  const steps = [userStep('old'), plannerStep({ response: 'old' }), apiStep('SYSTEM_MESSAGE')];
  const responses = [
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 3 }) } },
    { trajectorySummaries: { a: summary('RUNNING', { stepCount: 4 }) } },
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 5 }) } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: mockMonitorServer(responses, { a: steps }), onEvent: e => events.push(e), now: () => now });
  await monitor.poll();
  now += 2000;
  steps.push(compactStep({ createdAt: '2026-11-03T08:00:01Z' }));
  await monitor.poll();
  assert.equal(monitor.facts().category, 'compacting');
  now += 2000;
  steps.push(apiStep('CHECKPOINT', {}, { createdAt: '2026-11-03T08:00:03Z' }));
  await monitor.poll();
  const end = events.find(e => e.type === 'turn_end');
  assert.equal(end.compactedOnly, true);
  assert.deepEqual(events.filter(e => e.type === 'compact').map(e => e.phase), ['start']);
});

test('turn_end carries userText, agentText, toolCount and errors from steps', async () => {
  let now = Date.parse('2026-11-03T08:00:00Z');
  const steps = [userStep('old')];
  const responses = [
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 1 }) } },
    { trajectorySummaries: { a: summary('RUNNING', { stepCount: 3 }) } },
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 4 }) } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: mockMonitorServer(responses, { a: steps }), onEvent: e => events.push(e), now: () => now });
  await monitor.poll();
  now += 2000;
  steps.push(
    userStep('fix the parser'),
    plannerStep({ tools: ['read_file', 'edit_file'], inputTokens: 10000, cacheReadTokens: 400000 }),
  );
  await monitor.poll();
  assert.ok(events.some(e => e.type === 'context_big' && e.tokens === 410000));
  now += 3000;
  steps.push(plannerStep({ response: 'Parser fixed and tests pass.' }));
  await monitor.poll();
  const end = events.find(e => e.type === 'turn_end');
  assert.equal(end.userText, 'fix the parser');
  assert.equal(end.agentText, 'Parser fixed and tests pass.');
  assert.equal(end.toolCount, 2);
  assert.equal(end.errors, 0);
  assert.equal(end.compactedOnly, false);
});

test('conversations that appear while she looks at the screen herself are ignored for good', async () => {
  const responses = [
    { trajectorySummaries: { a: summary('IDLE') } },
    { trajectorySummaries: { a: summary('IDLE'), look: summary('RUNNING') } },
    { trajectorySummaries: { a: summary('IDLE'), look: summary('IDLE') } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: { call: async () => responses.shift() }, onEvent: e => events.push(e), tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  monitor.ignoreNew(true);
  await monitor.poll();
  monitor.ignoreNew(false);
  await monitor.poll();
  assert.deepEqual(events, []);
  assert.equal(monitor.facts().running, 0);
});

test('a look that starts and ends between two polls is still ignored', async () => {
  const responses = [
    { trajectorySummaries: { a: summary('IDLE') } },
    { trajectorySummaries: { a: summary('IDLE'), quick: summary('IDLE'), named: summary('RUNNING') } },
    { trajectorySummaries: { a: summary('IDLE'), quick: summary('IDLE'), named: summary('RUNNING'), later: summary('RUNNING') } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: { call: async () => responses.shift() }, onEvent: e => events.push(e), tailFactory: () => ({ read: async () => [] }) });
  await monitor.poll();
  // The whole look happens here, with no poll in between.
  monitor.ignoreNew(true);
  monitor.ignoreNew(false, 'named');
  await monitor.poll();
  assert.equal(monitor.facts().running, 0, 'the quick look and the named one are both left out');
  await monitor.poll();
  assert.equal(monitor.facts().running, 1, 'after one more poll, new conversations count again');
});

test('StepTail tracks pending full compaction and clears it on the next planner response', async () => {
  const steps = [
    userStep('hello'),
    plannerStep({ response: 'hi' }),
    apiStep('CHECKPOINT', { checkpoint: { checkpointIndex: 0, intentOnly: true, userIntent: 'intent only' } }),
  ];
  const { ls } = fakeStepServer({ a: steps });
  const tail = new StepTail(ls, 'a', { since: 0 });
  await tail.read();
  assert.equal(tail.compaction, null, 'intent-only checkpoints do not count as context compaction');

  steps.push(apiStep('CHECKPOINT', {
    checkpoint: { checkpointIndex: 1, sessionSummary: 's'.repeat(400) },
    metadata: { createdAt: '2026-11-03T08:01:00Z', retryInfos: [{ usage: { outputTokens: '5000', thinkingOutputTokens: '1200' } }] },
  }));
  await tail.read();
  assert.deepEqual(tail.compaction, { stepIndex: 3, checkpointIndex: 1, summaryTokens: 3800, postTokens: 0 });

  steps.push(userStep('next question'));
  await tail.read();
  assert.ok(tail.compaction.postTokens > 0, 'steps after compaction add to the post-compaction estimate');

  steps.push(plannerStep({ response: 'answered' }));
  await tail.read();
  assert.equal(tail.compaction, null, 'the next planner response clears pending compaction');
});

test('findPendingCompaction ignores compactions already followed by a planner reply', () => {
  const ck = apiStep('CHECKPOINT', { checkpoint: { checkpointIndex: 2, sessionSummary: 'x'.repeat(800) } });
  assert.deepEqual(findPendingCompaction([userStep('a'), ck], 10), {
    stepIndex: 11, checkpointIndex: 2, summaryTokens: 200, postTokens: 0,
  });
  assert.equal(findPendingCompaction([userStep('a'), ck, plannerStep({ response: 'done' })], 10), null);
});

test('idle focused conversations are primed for recent turns and turn_end includes prior turns and recent tools', async () => {
  let now = Date.parse('2026-11-03T08:00:00Z');
  const steps = [
    userStep('why is login failing?'),
    plannerStep({ tools: ['read_file'], response: 'The session cookie expires early.' }),
  ];
  const responses = [
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 2, annotations: { title: 'Login bug', lastUserViewTime: '2026-11-03T08:00:00Z' } }) } },
    { trajectorySummaries: { a: summary('RUNNING', { stepCount: 4, annotations: { title: 'Login bug', lastUserViewTime: '2026-11-03T08:00:00Z' } }) } },
    { trajectorySummaries: { a: summary('IDLE', { stepCount: 5, annotations: { title: 'Login bug', lastUserViewTime: '2026-11-03T08:00:00Z' } }) } },
  ];
  const events = [];
  const monitor = new Monitor({ ls: mockMonitorServer(responses, { a: steps }), onEvent: e => events.push(e), now: () => now });
  await monitor.poll();
  assert.deepEqual(events, [], 'priming an idle conversation emits no historical events');
  const idleFacts = monitor.facts();
  assert.equal(idleFacts.title, 'Login bug');
  assert.equal(idleFacts.userText, 'why is login failing?');
  assert.equal(idleFacts.agentText, 'The session cookie expires early.');
  assert.deepEqual(idleFacts.recentTurns, [
    { role: 'user', text: 'why is login failing?' },
    { role: 'agent', text: 'The session cookie expires early.' },
  ]);

  now += 2000;
  steps.push(
    userStep('please patch it and run tests'),
    plannerStep({ tools: ['read_file', 'edit_file', 'run_command'] }),
  );
  await monitor.poll();
  assert.deepEqual(monitor.facts().recentTools, ['read_file', 'edit_file', 'run_command']);

  now += 2000;
  steps.push(plannerStep({ response: 'Patched cookie TTL and tests pass.' }));
  await monitor.poll();
  const end = events.find(e => e.type === 'turn_end');
  assert.deepEqual(end.recentTools, ['read_file', 'edit_file', 'run_command']);
  assert.deepEqual(end.recentTurns, [
    { role: 'user', text: 'why is login failing?' },
    { role: 'agent', text: 'The session cookie expires early.' },
    { role: 'user', text: 'please patch it and run tests' },
    { role: 'agent', text: 'Patched cookie TTL and tests pass.' },
  ]);
});
