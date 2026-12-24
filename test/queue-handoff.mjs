import assert from 'node:assert/strict';
import { createQueueHandoff } from '../public/features/composer/queue-handoff.js';

const setup = () => {
  const view = { messages: [{ role: 'user', text: 'old' }], length: 1 };
  let time = 0;
  const visible = createQueueHandoff({ rendered: () => view, onExpire() {}, now: () => time });
  return { view, say: (...texts) => { view.messages.push(...texts.map(text => ({ role: 'user', text }))); view.length = view.messages.length; },
    ids: (queue, work = {}) => visible('a', queue, work).map(entry => entry.id), wait: ms => { time += ms; } };
};
const one = { id: '1', text: 'one' }, two = { id: '2', text: 'two' }, same = { id: '3', text: 'one' };

{ // The server takes the entry first; its message follows.
  const { say, ids } = setup();
  assert.deepEqual(ids([one]), ['1']);
  assert.deepEqual(ids([], { queueRunning: one, revision: 2 }), ['1']);
  say('one');
  assert.deepEqual(ids([], { queueRunning: one, revision: 2 }), []);
}
{ // The message comes first, then a failed delivery puts the entry back.
  const { say, ids, wait } = setup();
  ids([one]); say('one');
  assert.deepEqual(ids([one], { revision: 3 }), [], 'a late reply does not bring the row back');
  wait(1501);
  assert.deepEqual(ids([one]), ['1']);
}
{ // Entries sent together share one message; a repeated text still waits for its own.
  const { say, ids } = setup();
  ids([one, two, same]); say('one\ntwo');
  assert.deepEqual(ids([same], { queueConsumed: ['1', '2'], revision: 2 }), ['3']);
  assert.deepEqual(ids([], { queueConsumed: ['1', '2', '3'], revision: 3 }), ['3']);
  say('one');
  assert.deepEqual(ids([], { queueConsumed: ['1', '2', '3'], revision: 3 }), []);
}
{ // Removed by the user, or never echoed by the CLI.
  const { ids, wait } = setup();
  ids([one, two]);
  assert.deepEqual(ids([two]), ['2'], 'a cancelled entry leaves at once');
  assert.deepEqual(ids([], { queueConsumed: ['2'] }), ['2']);
  wait(3001);
  assert.deepEqual(ids([], { queueConsumed: ['2'] }), []);
}
console.log('PASS queue handoff: each entry is shown once until its message is rendered');
