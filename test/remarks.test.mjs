import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_REMARKS, RemarkLog } from '../sidecars/pet/lib/remarks.mjs';

const SCRATCH = mkdtempSync(join(tmpdir(), 'hagemi-remarks-'));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

test('RemarkLog stores AI remarks newest-first, caps length, and persists across restarts', () => {
  let clock = 1000;
  const file = join(SCRATCH, 'remarks.json');
  const log = new RemarkLog(file, { limit: 3, now: () => (clock += 1000) });

  const first = log.add({ trigger: 'turn_done', language: 'en', situation: 'Task finished', facts: ['Chat title: A'], text: 'Nice job!', mood: 'happy', model: 'Gemini 4 Hydrogen (Low)' });
  const second = log.add({ trigger: 'turn_error', language: 'zhs', situation: '代理出错了', facts: ['对话标题: B', '用户说: 修 bug'], text: '喵呜，报错了！', mood: 'sad', model: 'Gemini 4 Neon (Low)' });
  log.add({ trigger: 'turn_progress', language: 'en', situation: 'Working', facts: [], text: 'Still going.', mood: 'thinking', model: 'Gemini 4 Hydrogen (Low)' });
  const fourth = log.add({ trigger: 'idle_ponder', language: 'en', situation: 'Idle', facts: [], text: 'Fish?', mood: 'happy', model: 'Gemini 4 Hydrogen (Low)' });

  const listed = log.list();
  assert.equal(listed.length, 3, 'oldest entry trimmed at limit');
  assert.equal(listed[0].id, fourth.id, 'newest first');
  assert.equal(log.get(first.id), null, 'first was evicted');
  assert.deepEqual(log.get(second.id).facts, ['对话标题: B', '用户说: 修 bug']);

  // Reload from disk and verify persistence + clear.
  const reloaded = new RemarkLog(file, { limit: 3 });
  assert.equal(reloaded.list().length, 3);
  assert.equal(reloaded.get(second.id).text, '喵呜，报错了！');
  reloaded.clear();
  assert.deepEqual(reloaded.list(), []);
  assert.deepEqual(new RemarkLog(file).list(), []);
});

test('RemarkLog tolerates corrupt files and malformed entries', () => {
  const file = join(SCRATCH, 'corrupt.json');
  writeFileSync(file, '{ not valid json');
  const log = new RemarkLog(file);
  assert.deepEqual(log.list(), []);
  assert.equal(log.add({ text: '   ' }), null);
  assert.ok(MAX_REMARKS >= 50);
});
