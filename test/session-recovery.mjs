import assert from 'node:assert/strict';
import { createSessionRecovery } from '../server/application/connections/session-recovery.mjs';
import { createNotificationHandler } from '../server/application/connections/notifications.mjs';

const packet = (sessionUpdate, fields = {}) => ({ sessionId: 's', update: { sessionUpdate, ...fields } });
const title = packet('session_info_update', { title: 'Saved' });
const reply = packet('agent_message_chunk', { content: { type: 'text', text: 'Recovered reply' } });
const usage = packet('usage_update', { used: 100, size: 1000 });
const entry = { sessionId: 's', disconnected: true, settings: {}, session: { configOptions: [] }, events: [title] };
const conversations = new Map([['p', new Map([['s', entry]])]]);
const receive = createNotificationHandler({ conversations, publish: () => assert.fail('Replay must stay private') });
let fail = true;
const recovery = createSessionRecovery({
  acpProcesses: new Map([['p', {}]]),
  requireSessionCapability() {},
  providerSessions: {
    async load(id, record, { skipHistory }) {
      const saved = record.events;
      if (!skipHistory) receive(id, { method: 'session/update', params: reply });
      receive(id, { method: 'session/update', params: usage });
      assert.equal(record.events, saved);
      return { configOptions: [] };
    },
    async restoreSettings() { if (fail) throw new Error('restore failed'); },
  },
});

const originalSession = entry.session;
await assert.rejects(recovery.reconnectSession('p', entry), /restore failed/);
assert.deepEqual(entry.events, [title]);
assert.equal(entry.session, originalSession);
assert.equal(entry.disconnected, true);
fail = false;
await recovery.reconnectSession('p', entry);
assert.deepEqual(entry.events, [title, reply, usage]);
entry.disconnected = true;
entry.events = [title, reply];
await recovery.reconnectSession('p', entry);
assert.deepEqual(entry.events, [title, reply, usage]);
