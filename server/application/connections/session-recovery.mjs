import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { effortOption } from '../../../shared/policies/reasoning.js';

// Configuration/status events do not imply that the CLI persisted a conversation.
const conversationEvents = new Set([
  'user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk',
  'tool_call', 'tool_call_update',
]);
function canReplaceMissingThread(entry, events) {
  return Boolean(entry.continuation) || !events.some(packet =>
    conversationEvents.has((packet.update || packet).sessionUpdate));
}

// Own reconnect deduplication and rollback; provider adapters own native thread recovery.
export function createSessionRecovery({ acpProcesses, requireSessionCapability, rpc }) {
  const reconnects = new Map();
  async function reconnectSession(id, entry) {
    const key = `${id}:${entry?.sessionId}`;
    if (reconnects.has(key)) return reconnects.get(key);
    const task = reconnectSessionOnce(id, entry); reconnects.set(key, task);
    try { return await task; } finally { if (reconnects.get(key) === task) reconnects.delete(key); }
  }
  async function reconnectSessionOnce(id, entry) {
    if (!entry?.disconnected || !acpProcesses.has(id)) return;
    requireSessionCapability(id, 'load');
    const previousEvents = entry.events;
    entry.events = [];
    entry.restoring = true;
    try {
      const savedModel = entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue;
      const savedOptions = entry.session?.configOptions || [];
      const ccrThreads = entry.session?.ccrThreads;
      const switchedToCodex = Boolean(ccrThreads?.claude && ccrThreads.codex === entry.session.nativeSessionId);
      entry.session = { ...await rpc(id, 'session/load', { sessionId: entry.sessionId, nativeSessionId: entry.session?.nativeSessionId, ccrThreads, reasoningEffort: effortOption(entry.session?.configOptions)?.currentValue || entry.settings?.reasoningEffort || undefined, model: entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue, allowEmpty: canReplaceMissingThread(entry, previousEvents) || switchedToCodex, cwd: entry.cwd, mcpServers: [], ...(sessionTrustAllTools(entry) ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}) }), sessionId: entry.sessionId, cwd: entry.cwd };
      const modelOption = entry.session.configOptions?.find(o => o.id === 'model');
      if (savedModel && modelOption && (modelOption.options || []).flatMap(o => o.options || [o]).some(o => o.value === savedModel) && modelOption.currentValue !== savedModel) {
        const result = await rpc(id, 'session/set_config_option', { sessionId: entry.sessionId, configId: 'model', value: savedModel });
        if (result.configOptions) entry.session.configOptions = result.configOptions;
      }
      for (const saved of savedOptions.filter(o => o.id !== 'model')) {
        const option = entry.session.configOptions?.find(o => o.id === saved.id);
        if (option && option.currentValue !== saved.currentValue && (option.options || []).flatMap(o => o.options || [o]).some(o => o.value === saved.currentValue)) {
          const result = await rpc(id, 'session/set_config_option', { sessionId: entry.sessionId, configId: saved.id, value: saved.currentValue });
          if (result.configOptions) entry.session.configOptions = result.configOptions;
        }
      }
      entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || '';
      entry.settings.reasoningEffort = effortOption(entry.session.configOptions)?.currentValue || '';
      if (previousEvents.length) entry.events = previousEvents;
      delete entry.disconnected;
    } catch (error) { entry.events = previousEvents; throw error; }
    finally { delete entry.restoring; }
  }
  return { reconnectSession };
}
