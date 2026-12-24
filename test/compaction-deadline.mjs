import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { watchCompactionDeadline } from '../server/application/tasks/compaction-deadline.mjs';
import { workerActivity } from '../server/infrastructure/providers/antigravity-activity.mjs';

// A heartbeat, an idle cache refresh, sustained reads and counter reset.
const start = { bytes: 0, reads: 0, writes: 0 };
assert.equal(workerActivity(start, { bytes: 80, reads: 10, writes: 10 }), false);
assert.equal(workerActivity(start, { bytes: 45376, reads: 34, writes: 27 }), false);
assert.equal(workerActivity(start, { bytes: 16198, reads: 17, writes: 14 }), false);
assert.equal(workerActivity(start, { bytes: 15000, reads: 90, writes: 9 }), true);
assert.equal(workerActivity(start, { bytes: 95000, reads: 19, writes: 17 }), true);
assert.equal(workerActivity(start, { bytes: -1, reads: 4, writes: 0 }), undefined);

mock.timers.enable({ apis: ['setTimeout'] });
const advance = async (ms = 12000) => {
  mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
};
function watch(sample) {
  const events = [];
  const stop = watchCompactionDeadline({ sample, timeoutMs: 110000, expire: (...args) => events.push(args) });
  return { events, stop };
}
try {
  const samples = [undefined, false, false, true, false, false, false];
  const idle = watch(() => samples.shift());
  const busy = watch(() => true);
  const unavailable = watch(() => { throw new Error('procfs unavailable'); });
  for (let i = 1; i <= 25; i++) {
    await advance();
    assert.deepEqual(idle.events, i < 7 ? [] : [['idle', 36000]]);
    assert.deepEqual(unavailable.events, i < 10 ? [] : [['timeout', 110000]]);
    assert.deepEqual(busy.events, i < 25 ? [] : [['maximum', 300000]]);
  }

  const pending = Promise.withResolvers();
  const finished = watch(() => pending.promise);
  await advance();
  finished.stop();
  pending.resolve(true);
  await advance();
  await advance(300000);
  assert.deepEqual(finished.events, [], 'late observations cannot cancel a subsequent task');
} finally { mock.timers.reset(); }
console.log('PASS: worker activity, consecutive idle periods, absolute cap, missing metrics and late samples');
