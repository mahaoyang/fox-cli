import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { createQueueService } from '../server/application/queues/controller.mjs';

function setup(queue, { steer } = {}) {
  const sent = [], profile = { id: 'p', provider: 'claude' };
  const entry = { sessionId: 's', events: [], workState: { queue } };
  let service;
  const runner = createSessionRunner({ onChange: task => service?.taskChanged(task) });
  service = createQueueService({
    runner, steer, instances: new Map([['p', profile]]), conversations: new Map([['p', new Map([['s', entry]])]]),
    lifecycle: { isLocked: () => false }, operation: (_id, name) => name === 'steer' ? 'steer' : undefined,
    async saveConversations() {}, publish() {},
    promptService: { start: (_item, sid, data) => runner.start('p', sid, 'prompt', async () => {
      sent.push(data.text); data.onAccepted?.(); return { stopReason: 'end_turn' };
    }) },
  });
  return { sent, entry, runner, service };
}
async function until(check) { for (let n = 0; n < 100 && !check(); n++) await delay(5); assert.ok(check()); }

// CLI commands only work at the start of their own message.
{
  const { sent, entry, service } = setup(['one', 'two', '/review', ' /init', 'three', 'four'].map(text => ({ id: text.trim().replace('/', ''), text })));
  service.resume('p', 's');
  await until(() => !entry.workState.queue.length && !service.busy('p', 's'));
  assert.deepEqual(sent, ['one\ntwo', '/review', ' /init', 'three\nfour']);
}
// Steering sends the ordinary message and leaves the following command queued.
{
  const steered = [];
  const { entry, runner, service } = setup([{ id: 'a', text: 'note' }, { id: 'b', text: '/review' }], {
    steer: async (_item, data) => { steered.push(data.text); return { status: 200, value: {} }; },
  });
  let finish;
  const active = runner.start('p', 's', 'prompt', () => new Promise(resolve => { finish = resolve; }));
  await delay(0);
  service.resume('p', 's');
  await until(() => steered.length && !service.busy('p', 's'));
  assert.deepEqual(steered, ['note']);
  assert.deepEqual(entry.workState.queue.map(value => value.id), ['b']);
  service.pause('p', 's'); finish({ stopReason: 'end_turn' }); await active.promise;
}
console.log('PASS: queued CLI commands stay separate from ordinary messages, including when steering');
