import assert from 'node:assert/strict';
import { createLiveDelivery } from '../server/application/live/delivery.mjs';

const entry = {};
let task = null,
  locked = false,
  queued = true,
  starts = 0,
  steers = 0;
const capabilities = { agentCapabilities: { _meta: { fox: { extensionMethods: ['_session/steer'] } } } };
const cancellingPrompts = new Set();
const deliver = createLiveDelivery({
  conversations: new Map([['p', new Map([['s', entry]])]]),
  cancellingPrompts,
  lifecycle: { isLocked: () => locked },
  runner: { list: () => (task ? [task] : []) },
  initializations: new Map([['p', capabilities]]),
  rpc: async () => {
    steers++;
    return { queued };
  },
  instances: new Map([['p', { id: 'p' }]]),
  startPrompt: () => {
    starts++;
    return Promise.resolve();
  }
});
const send = (autoRespond = false) =>
  deliver('p', 's', { seq: 1, type: 'user.annotation', payload: {} }, autoRespond);
assert.equal(await send(), 'pending');
assert.equal(await send(true), 'delivered');
assert.equal(starts, 1);
task = { sessionId: 's', kind: 'prompt' };
assert.equal(await send(), 'delivered');
queued = false;
assert.equal(await send(true), 'pending');
queued = undefined;
assert.equal(await send(true), 'unconfirmed');
assert.equal(starts, 1, 'uncertain steer must not fall back to a duplicate prompt');
capabilities.agentCapabilities._meta.fox.extensionMethods = [];
assert.equal(await send(true), 'pending');
assert.equal(steers, 3);
task = null;
locked = true;
assert.equal(await send(true), 'pending');
locked = false;
cancellingPrompts.add('p:s');
assert.equal(await send(true), 'pending');
cancellingPrompts.clear();
entry.archivedAt = Date.now();
assert.equal(await send(true), 'pending');
assert.equal(starts, 1);
console.log(
  'PASS: live delivery capability, idle opt-in, uncertain steer, cancellation and lifecycle guards'
);
