import assert from 'node:assert/strict';
import { createSessionDiscovery } from '../server/application/connections/discovery.mjs';
import { createLiveDelivery } from '../server/application/live/delivery.mjs';

const entry = {};
let task = null,
  locked = false,
  queued = true,
  steers = 0;
const capabilities = { agentCapabilities: { _meta: { fox: { extensionMethods: ['_session/steer'] } } } };
const cancellingPrompts = new Set();
const deliver = createLiveDelivery({
  conversations: new Map([['p', new Map([['s', entry]])]]),
  cancellingPrompts,
  lifecycle: { isLocked: () => locked },
  runner: { list: () => (task ? [task] : []) },
  operation: createSessionDiscovery({ instances: new Map(), initializations: new Map([['p', capabilities]]) }).operation,
  rpc: async () => {
    steers++;
    return { queued };
  },
});
const event = { seq: 1, type: 'user.annotation', payload: {} };
const send = () => deliver('p', 's', event);
assert.equal(await send(), 'pending');
assert.equal(await send(), 'pending');
task = { sessionId: 's', kind: 'prompt' };
assert.equal(await send(), 'delivered');
queued = false;
assert.equal(await send(), 'pending');
queued = undefined;
event.delivery = await send();
assert.equal(event.delivery, 'unconfirmed');
assert.equal(await send(), 'unconfirmed', 'uncertain steer must not auto-start a duplicate prompt');
capabilities.agentCapabilities._meta.fox.extensionMethods = [];
delete event.delivery;
assert.equal(await send(), 'pending');
assert.equal(steers, 3);
task = null;
locked = true;
assert.equal(await send(), 'pending');
locked = false;
cancellingPrompts.add('p:s');
assert.equal(await send(), 'pending');
cancellingPrompts.clear();
entry.archivedAt = Date.now();
assert.equal(await send(), 'pending');

console.log(
  'PASS: live delivery capability, idle annotations, uncertain steer, cancellation and lifecycle guards'
);
