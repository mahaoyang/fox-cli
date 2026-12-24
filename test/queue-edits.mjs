import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createQueueEdits } from '../public/features/composer/queue-edits.js';

mock.timers.enable({ apis: ['setInterval'] });
const renewals = [], notices = [], errors = [];
let pending;
const client = {
  async pause(item, sid, reason, id) {
    if (id === 'offline') throw new Error('offline');
  },
  async renewEditing(item, sid, id) { renewals.push(id); },
  async finishEditing() { return pending?.promise; },
  async resume() {},
};
const edits = createQueueEdits({ client, report: key => notices.push(key), onError: error => errors.push(error.message) });
const item = { id: 'profile', sessionId: 'a' };
try {
  const finish = await edits.begin(item, { id: 1 });
  mock.timers.tick(30000);
  pending = Promise.withResolvers();
  const failed = finish();
  mock.timers.tick(30000);
  assert.deepEqual(renewals, [1], 'never re-acquire a lock behind its release');
  pending.reject(new Error('offline'));
  await failed;
  assert.equal(await edits.begin(item, { id: 'offline' }), null);
  assert.deepEqual(errors, ['offline']);
  mock.timers.tick(30000);
  assert.deepEqual(notices, ['profile:a']);
  assert.deepEqual(renewals, [1, 1]);
  const next = await edits.begin(item, { id: 2 });
  mock.timers.tick(30000);
  assert.deepEqual(renewals, [1, 1, 2], 'a replacement owns the only renewal');
  pending = Promise.withResolvers();
  const late = next();
  edits.discard(item.id, item.sessionId);
  pending.reject(new Error('session gone'));
  await late;
  mock.timers.tick(30000);
  assert.deepEqual(renewals, [1, 1, 2]);
  assert.deepEqual(notices, ['profile:a']);
  await edits.begin(item, { id: 3 });
  await edits.begin({ ...item, sessionId: 'b' }, { id: 4 });
  edits.discard(item.id);
  mock.timers.tick(30000);
  assert.deepEqual(renewals, [1, 1, 2], 'deleting a profile stops all renewals');
  console.log('PASS: queue edit renewals, failed releases, replacement and removal');
} finally { mock.timers.reset(); }
