import assert from 'node:assert/strict';
import { appendHistory } from '../server/domain/history.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { writeJson } from '../server/infrastructure/persistence/json.mjs';
import { createConversationPersistence } from '../server/infrastructure/persistence/conversations.mjs';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-bench-'));
const value = Array.from({ length: 40000 }, (_, i) => ({ sessionId: `s${i}`, text: '测试历史'.repeat(100) }));
async function measure(label, save) {
  let delay;
  const start = performance.now();
  const tick = new Promise(resolve => setTimeout(() => { delay = performance.now() - start; resolve(); }, 0));
  await save(); const elapsed = performance.now() - start;
  await tick;
  return { operation: label, elapsedMs: +elapsed.toFixed(1), timerDelayMs: +delay.toFixed(1) };
}
try {
  const results = [];
  results.push(await measure('legacy synchronous JSON/write', () => writeJson(path.join(directory, 'sync.json'), value)));
  const conversations = new Map([['p', new Map(Array.from({ length: 500 }, (_, i) => [
    `s${i}`, { sessionId: `s${i}`, events: Array.from({ length: 80 }, () => ({ text: '测试历史'.repeat(100) })) },
  ]))]]);
  const instances = new Map([['p', {}]]), sessions = new Map();
  let store = createConversationPersistence({ file: path.join(directory, 'legacy.json'), conversations, instances, sessions });
  try {
    await store.save(); await store.close();
    conversations.clear();
    store = createConversationPersistence({ file: path.join(directory, 'legacy.json'), conversations, instances, sessions });
    await store.save(); // Warm the restarted Worker before the incremental measurement.
    appendHistory(conversations.get('p').get('s250'), { text: 'one changed conversation' });
    results.push(await measure('500 sessions: commit one changed history', () => store.save()));
    await store.close(); conversations.clear();
    store = createConversationPersistence({ file: path.join(directory, 'legacy.json'), conversations, instances, sessions });
    assert.equal(conversations.get('p').get('s250').events.at(-1).text, 'one changed conversation', 'benchmark must measure a durable mutation');
  } finally { await store.close(); }
  console.table(results);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const runner = createSessionRunner();
  const tasks = Array.from({ length: 5000 }, (_, i) => runner.start(`p${i}`, 's', 'prompt', () => gate));
  const start = performance.now();
  for (let i = 0; i < 100000; i++) { runner.busy('p2500'); runner.list('p2500'); }
  console.log(`5000 concurrent profiles; 100000 indexed busy/list query pairs: ${(performance.now() - start).toFixed(1)} ms`);
  release(); await Promise.all(tasks.map(task => task.promise));
} finally { await fs.rm(directory, { recursive: true, force: true }); }
