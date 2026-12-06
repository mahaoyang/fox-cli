import assert from 'node:assert/strict';
import { createProviderRuntime } from '../server/application/connections/runtime.mjs';
import { createProviderSessionProtocol } from '../server/infrastructure/providers/session-protocol.mjs';

const requests = [];
const runtime = createProviderRuntime({
  acpProcesses: new Map([['profile', {}]]), requireSessionCapability() {},
  providerSessions: createProviderSessionProtocol({ rpc: async (id, method, params) => {
    requests.push({ method, params });
    if (!params.allowEmpty) throw new Error('no rollout found for thread id missing');
    return { sessionId: 'logical', nativeSessionId: 'replacement', configOptions: [] };
  } }),
});
const metadata = [{ update: { sessionUpdate: 'config_option_update', configOptions: [] } }, { update: { sessionUpdate: 'session_info_update' } }];
const empty = { sessionId: 'logical', session: { nativeSessionId: 'missing' }, events: metadata, disconnected: true, settings: {}, cwd: '/work' };
await runtime.reconnectSession('profile', empty);
assert.equal(requests.at(-1).params.allowEmpty, true, 'metadata does not make an unprompted thread durable');
assert.equal(empty.session.nativeSessionId, 'replacement');
assert.equal(empty.events, metadata);
assert.equal(empty.disconnected, undefined);
for (const kind of ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update']) {
  const events = [...metadata, { update: { sessionUpdate: kind } }];
  const entry = { ...empty, disconnected: true, events };
  await assert.rejects(runtime.reconnectSession('profile', entry), /no rollout/);
  assert.equal(entry.events, events, 'failed restore preserves historical messages');
  assert.equal(entry.disconnected, true);
}
console.log('PASS: empty thread metadata recovery and nonempty history protection');
