import { antigravityEnv, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity } from '../server/infrastructure/providers/antigravity.mjs';
import { resolveSystemBinary } from '../server/infrastructure/processes/installed-binary.mjs';
import { initializeAgentDirectories, executableSearchPath, realUserHome, systemAgentEnv } from '../server/infrastructure/processes/agent-env.mjs';
import { restorePendingKiroCredentials } from '../server/infrastructure/providers/kiro-credentials.mjs';
import { createSimulation } from '../server/infrastructure/providers/simulation.mjs';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';
import { createCcrModelDiscovery } from '../server/infrastructure/providers/codex-ccr-models.mjs';
import { readCliLogs } from '../server/infrastructure/logging/cli.mjs';
import { createSessionProcesses } from '../server/infrastructure/processes/sessions.mjs';
import { discoverKiroModelTemplate } from '../server/infrastructure/providers/kiro-model-template.mjs';
import { ccrOrigin, deepseekCredentials } from '../server/infrastructure/providers/deepseek-credentials.mjs';
import { createDeepseekAdapter } from '../server/infrastructure/providers/deepseek.mjs';
import { createClaudeAdapter } from '../server/infrastructure/providers/claude.mjs';
import { claudeEnv, claudeSystemEnv, resolveClaude } from '../server/infrastructure/providers/claude-runtime.mjs';
import { cachedCcrModels } from '../server/infrastructure/providers/ccr-model-cache.mjs';
import { createCcrClientAdapter, getCcrUsage } from '../server/infrastructure/providers/ccr.mjs';
import assert from 'node:assert/strict';
import { createProviderRuntime } from '../server/application/connections/runtime.mjs';
import { createProviderSessionProtocol } from '../server/infrastructure/providers/session-protocol.mjs';

const requests = [];
const runtime = createProviderRuntime({ createCcrClientAdapter, getCcrUsage, cachedCcrModels, claudeEnv, claudeSystemEnv, resolveClaude, createClaudeAdapter, createDeepseekAdapter, ccrOrigin, deepseekCredentials, discoverKiroModelTemplate, createSessionProcesses, readCliLogs, createCcrModelDiscovery, createCodexAdapter, createSimulation, restorePendingKiroCredentials, initializeAgentDirectories, executableSearchPath, realUserHome, systemAgentEnv, resolveSystemBinary, antigravityEnv, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity,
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
