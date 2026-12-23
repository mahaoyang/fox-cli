import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { backgroundTaskOwners, createBackgroundActivity } from '../server/application/tasks/background-activity.mjs';
import { createDurableTaskStore } from '../server/infrastructure/durable-tasks/store.mjs';
import { createTabReplies } from '../public/features/navigation/tab-replies.js';

const conversations = new Map([
  ['a', new Map([['native', {}], ['idle', {}], ['archived', { archivedAt: 1 }], ['branch', { handoffGroup: 'g' }]])],
  ['b', new Map([['durable', {}], ['moved', { handoffGroup: 'g', backgroundTaskOrigins: [{ profileId: 'a', sessionId: 'gone' }] }]])],
]);
const native = new Set(['native', 'archived', 'gone']), durable = new Set(['durable']), sent = [];
let subscribed = false;
const activity = createBackgroundActivity({
  conversations, intervalMs: 5, subscribed: () => subscribed, publish: list => sent.push(list.map(row => row.sessionId)),
  acpProcesses: new Map([['a', { listBackgroundTasks: id => native.has(id) ? [{}] : [] }], ['b', {}]]),
  durableTasks: { isActive: (profileId, id) => profileId === 'b' && durable.has(id) },
});
assert.deepEqual([...backgroundTaskOwners(conversations, 'a', 'branch').keys()], ['a:branch', 'a:gone']);
await delay(30);
assert.deepEqual(sent, [], 'nothing is polled without a window');
subscribed = true;
await delay(30);
assert.deepEqual(sent, [['native', 'branch', 'durable', 'moved']], 'only changes are sent');
native.clear(); durable.clear();
await delay(30);
assert.deepEqual(sent.at(-1), []);
activity.dispose();

// The dot: a reply first, then background work, then an unread reply.
const listeners = {};
globalThis.EventSource = class { addEventListener(type, handler) { listeners[type] = data => handler({ data: JSON.stringify(data) }); } };
const replies = createTabReplies({ tabKey: (id, sid) => `${id}:${sid}`, selectedKey: () => '', onChange() {} });
replies.connect();
const dot = active => replies.indicator({ id: 'a' }, 's', active);
const session = { profileId: 'a', sessionId: 's' };
listeners.ready([]);
listeners.background([session]);
assert.equal(dot(true), 'background', 'the open session breathes too');
listeners.reply({ ...session, taskId: '1', status: 'running' });
assert.equal(dot(false), 'running');
listeners.reply({ ...session, taskId: '1', status: 'succeeded' });
assert.equal(dot(false), 'background');
listeners.background([]);
assert.equal(dot(false), 'unread');
// Compaction breathes too, but finishing it is not a new reply.
listeners.reply({ ...session, taskId: '2', kind: 'compact', status: 'running' });
assert.equal(dot(true), 'running');
listeners.reply({ ...session, taskId: '2', kind: 'compact', status: 'succeeded' });
assert.equal(dot(false), 'idle');
listeners.ready([{ ...session, taskId: '3', kind: 'compact', status: 'running' }]);
assert.equal(dot(false), 'running', 'a reloaded window restores the compaction dot');

if (process.platform === 'linux') {
  const dir = await mkdtemp(join(tmpdir(), 'fox-background-activity-'));
  try {
    const store = createDurableTaskStore(dir);
    const scope = { profileId: 'a', sessionId: 's', toolId: 't', cwd: dir, source: '测试' };
    const task = store.submit(scope, { requestId: 'r', kind: 'job', title: 'sleep', command: 'sleep', args: ['30'] }, { PATH: process.env.PATH }, process.execPath);
    assert.equal(store.isActive('a', 's'), true);
    assert.equal(store.isActive('a', 'other'), false);
    store.operate('a', 's', task.toolCallId, 'stop');
    for (let i = 0; i < 100 && store.isActive('a', 's'); i++) await delay(100);
    assert.equal(store.isActive('a', 's'), false);
    assert.equal(store.list('a', 's')[0].status, 'stopped');
  } finally { await rm(dir, { recursive: true, force: true }); }
}
console.log('PASS: session tabs breathe while a reply or background work is running');
