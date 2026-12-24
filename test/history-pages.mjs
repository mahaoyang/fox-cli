import assert from 'node:assert/strict';
import { completeHistoryPage } from '../public/features/history/pages.js';
import { createHistoryPageBuffer } from '../public/features/history/page-buffer.js';
import { createHistorySnapshot } from '../public/features/history/snapshot.js';

const events = Array.from({ length: 1000 }, (_, i) => i);
const latest = { events: events.slice(936), historyStart: 936, historyBefore: 936, historyVersion: 'e:1' };
const controller = new AbortController();
let reads = 0;
const options = {
  signal: controller.signal,
  filled: rows => rows.length >= 300,
  async readPage({ before, historyVersion }) {
    if (++reads === 1) return { stale: true, historyVersion: 'e:2' };
    assert.equal(historyVersion, 'e:2');
    const start = before - 64;
    return { events: events.slice(start, before), start, before: start };
  },
};
const full = await completeHistoryPage(latest, options);
assert.equal(full.events.length, 320);
assert.deepEqual(full.events, events.slice(full.historyStart));
assert.equal(full.historyVersion, 'e:1', 'the live tail still starts at the original revision');
assert.equal(full.historyBefore, full.historyStart);
const extend = readPage => completeHistoryPage(latest, { ...options, readPage });
assert.deepEqual(await extend(async () => { throw Error('offline'); }), latest);
assert.deepEqual(await extend(async () => ({ stale: true, historyVersion: 'restart:1' })), latest);
let attempts = 0;
await extend(async () => { attempts++; return { stale: true, historyVersion: 'e:3' }; });
assert.equal(attempts, 8, 'a constantly changing revision cannot stall the first paint');

const history = createHistorySnapshot({
  currentView: () => () => true,
  completePage: (_, snapshot) => completeHistoryPage(snapshot, {
    signal: controller.signal, filled: () => true, coverFrom: 0,
    async readPage({ before }) {
      history.record({ sessionId: 's', historyVersion: 'e:2' });
      return { start: 0, before: null, events: events.slice(0, before) };
    },
  }),
});
const recovered = await history.read('s', async () => ({ events: [12], start: 12, before: 12, historyVersion: 'e:1' }));
assert.equal(recovered.historyStart, 0);
assert.equal(recovered.historyBefore, null);
assert.deepEqual(recovered.events, events.slice(0, 13));
assert.equal(recovered.tail.length, 1, 'packets arriving during extension stay in the snapshot tail');
assert.deepEqual(await extend(async () => {
  controller.abort();
  return { events: ['obsolete'], start: 935, before: 935 };
}), latest);
const started = Promise.withResolvers();
const overlapping = createHistorySnapshot({
  currentView: () => () => true,
  completePage(_, snapshot, signal) {
    started.resolve();
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(snapshot), { once: true }));
  },
});
const first = overlapping.read('s', async () => latest);
await started.promise;
await overlapping.read('s', async () => ({ historyVersion: 'e:3', events: [] }));
assert((await first).superseded, 'a newer snapshot cancels in-flight extension even in the same view');
const slow = Promise.withResolvers();
const buffer = createHistoryPageBuffer({ isCurrent: () => true, before: 12, historyVersion: 'e:3', readPage: () => slow.promise });
assert.equal(await buffer.take(Promise.resolve(false)), undefined);
const older = { before: null, start: 0, events: events.slice(0, 12) };
slow.resolve(older);
assert.equal(await buffer.take(), older, 'a slow mode change leaves its page available for scrolling');
buffer.close();
console.log('PASS bounded history reads, version changes, cancellation and live tail');
