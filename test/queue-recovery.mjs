import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createQueueService } from '../server/application/queues/controller.mjs';
import { createQueueActions } from '../server/application/queues/actions.mjs';
import { createSessionEditActions } from '../server/application/sessions/edit-actions.mjs';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { createCompactService } from '../server/application/tasks/compact.mjs';
import { createCompactionManager } from '../server/application/tasks/compaction-jobs.mjs';
import { createBackendQueries } from '../server/application/state/queries.mjs';
import { queueDelta } from '../shared/policies/queue.js';

function setup(workState, extra = {}) {
  const entry = { sessionId: 's', events: [], workState }, item = { id: 'p', provider: 'kiro' };
  const records = new Map([['s', entry]]);
  const sent = [], events = [], saved = [];
  let service;
  const runner = createSessionRunner({ onChange: task => service?.taskChanged(task) });
  const deps = {
    runner, instances: new Map([['p', item]]), conversations: new Map([['p', records]]),
    lifecycle: { isLocked: () => false }, publish: (_, type) => events.push(type),
    async saveConversations() { saved.push(structuredClone(entry.workState)); },
    promptService: { start: (_, sid, data) => runner.start('p', sid, 'prompt', async () => {
      sent.push(data.text); data.onAccepted(); return { stopReason: 'end_turn' };
    }) }, ...extra,
  };
  service = createQueueService(deps);
  return { service, deps, item, records, entry, sent, events, saved };
}
const queue = ['one', 'two', '/review', 'three'].map((text, i) => ({ id: String(i), text }));
{
  const { service, records, events, entry } = setup({}, { editLeaseMs: 10 });
  const act = createQueueActions({ queueService: service });
  const cmd = action => act({ operation: 'control-queue', id: 'p', input: { sessionId: 's', action, reason: 'editing', editToken: 'e' } });
  await cmd('pause');
  entry.archivedAt = Date.now();
  await assert.rejects(cmd('renew-edit'), { status: 404 });
  records.delete('s'); service.forget('p', 's');
  for (const action of ['renew-edit', 'pause', 'finish-edit', 'resume', 'wake']) await assert.rejects(cmd(action), { status: 404 });
  await delay(25);
  assert.deepEqual(service.list('p'), []);
  assert.deepEqual(events, ['queue']);
}
for (const failure of ['reconnect', 'model']) {
  let broken = true;
  function check() { if (broken) throw new Error('unavailable'); }
  const { service, entry, sent, saved } = setup({ queue, pendingModelOptions: { model: 'old' } }, {
    startAcp() {}, reconnectSession: check, modelService: { change: check },
  });
  entry.disconnected = failure === 'reconnect';
  service.resume('p', 's');
  await delay(0);
  assert.deepEqual(sent, []);
  assert.deepEqual(saved.at(-1).queue, queue);
  assert.equal(saved.at(-1).queueEnabled, false);
  assert.equal(saved.at(-1).queuePauseReason, 'preflight');
  assert.equal(entry.workState.queueConsumed, undefined);
  broken = false;
  service.resume('p', 's');
  await delay(0);
  assert.deepEqual(sent, ['one\ntwo', '/review', 'three']);
  assert.deepEqual(entry.workState.queueConsumed, ['0', '1', '2', '3']);
}
{
  const { service, sent, saved } = setup({ queue, queueRunning: queue[0] });
  service.list('p'); service.getTask('p', 's', '0'); service.snapshot('p', 's');
  await delay(300);
  assert.deepEqual(sent, []);
  assert.deepEqual(saved, []);
  await service.start();
  assert.equal(saved[0].lastQueueResult.status, 'unconfirmed');
  await delay(300);
  assert.deepEqual(sent, ['two', '/review', 'three']);
}
{
  const { deps, entry } = setup({ queueEnabled: false });
  const act = createSessionEditActions(deps);
  const edit = value => act({ operation: 'work-state', id: 'p', input: { sessionId: 's', value } });
  const rows = Array.from({ length: 500 }, (_, id) => ({ id: String(id), text: 'ok' }));
  const draft = '字'.repeat(200_000);
  rows[0].text = draft;
  assert.equal((await edit({ draft, queue: rows })).status, 200);
  const before = entry.workState;
  for (const value of [{ draft: draft + 'a' }, { queue: [...rows, { id: 'x', text: 'new' }] },
    { queue: [{ id: 'x', text: draft + 'a' }] }, { queueDelta: queueDelta([], [{ id: 'x', text: 'new' }]) }]) {
    assert.equal((await edit({ ...value, autoCompact: true })).status, 413);
    assert.equal(entry.workState, before);
  }
  const [a, b, c, d] = queue;
  await edit({ queue: [a, b, c], draft: '' });
  await edit({ queueDelta: queueDelta([a, b], [b, a, d]) });
  assert.deepEqual(entry.workState.queue, [b, a, c, d]);
  entry.workState.queueConsumed = [b.id];
  await edit({ queueDelta: queueDelta([a, b], [a, { ...b, text: 'old edit' }]) });
  assert.deepEqual(entry.workState.queue, [a, c, d]);
}
{
  const { deps, item } = setup({});
  let calls = 0;
  const compaction = createCompactionManager({ waiters: new Map(), operation: () => true,
    rpc: async () => ({ compacted: false, error: 'failure ' + ++calls }) });
  const service = createCompactService({ ...deps, operation: () => true, compaction });
  const queries = createBackendQueries(deps);
  const run = jobId => service.run(item, 's', { async: true, jobId });
  await run('a'); await deps.runner.settle();
  await run('b');
  const first = queries.compact('p', 's', 'a');
  assert.equal(first.error, 'failure 1');
  assert.equal(queries.compact('p', 'other', 'a'), null);
  assert.deepEqual(await run('a'), first);
  await deps.runner.settle();
  assert.equal(queries.compact('p', 's', 'b').error, 'failure 2');
  assert.equal(calls, 2);
}
{
  const { service, entry } = setup({});
  service.notifyWork('p', 's', false);
  service.pauseProfile('p');
  assert.equal(service.snapshot('p', 's').enabled, true, 'an idle session must stay enabled');
  entry.expertQueue = [{ jobId: 'pending' }];
  service.pauseProfile('p');
  assert.equal(service.snapshot('p', 's').enabled, false);
}
// A model failure with only a delegated item must not launch it on the old model.
{
  let broken = true, launches = 0;
  const choice = { model: 'next' };
  const { service, entry } = setup({ pendingModelOptions: choice }, {
    modelService: { change() { if (broken) throw new Error('model offline'); } },
    onIdle() { launches++; },
  });
  entry.expertQueue = [{ jobId: 'later' }];
  service.requestIdle('p', 's');
  await delay(0);
  assert.equal(launches, 0);
  assert.equal(entry.workState.queuePauseReason, 'preflight');
  assert.equal(entry.workState.pendingModelOptions, choice);
  broken = false;
  service.resume('p', 's');
  await delay(0);
  assert.equal(launches, 1);
  assert.equal(entry.workState.pendingModelOptions, null);
}
{
  const { service, entry, deps } = setup({ queue: [{ id: 'a', text: '/help' }, { id: 'b', text: '/compact' }] });
  const act = createSessionEditActions(deps);
  const before = entry.workState.queue;
  const result = service.clearPending('p', 's', () => 0);
  assert.deepEqual(result, { user: 2, bot: 0 });
  assert.equal(service.getTask('p', 's', 'a').kind, 'help');
  assert.equal(service.getTask('p', 's', 'b').kind, 'compact');
  assert.equal(service.getTask('p', 's', 'b').status, 'cancelled');
  assert.deepEqual(entry.workState.queueConsumed, ['a', 'b']);
  await act({ operation: 'work-state', id: 'p', input: { sessionId: 's', value: { queue: before } } });
  assert.deepEqual(entry.workState.queue, []);
}
console.log('PASS: stale leases, preflight pause, explicit startup recovery, atomic work limits and retained compaction jobs');
