import { effortOption } from '../../../shared/policies/reasoning.js';

// Configuration/status events do not imply that the CLI persisted a conversation.
const conversationEvents = new Set([
  'user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk',
  'tool_call', 'tool_call_update',
]);
function canReplaceMissingThread(entry, events) {
  return Boolean(entry.continuation) || !events.some(packet =>
    !packet.historyOnly && conversationEvents.has((packet.update || packet).sessionUpdate));
}

// Own reconnect deduplication and rollback; provider adapters own native thread recovery.
export function createSessionRecovery({ acpProcesses, requireSessionCapability, providerSessions }) {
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
      const savedOptions = entry.session?.configOptions || [];
      entry.session = await providerSessions.load(id, entry, { allowEmpty: canReplaceMissingThread(entry, previousEvents) });
      await providerSessions.restoreSettings(id, entry.session, savedOptions);
      entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || '';
      entry.settings.reasoningEffort = effortOption(entry.session.configOptions)?.currentValue || '';
      if (previousEvents.length) entry.events = previousEvents;
      delete entry.disconnected;
    } catch (error) { entry.events = previousEvents; throw error; }
    finally { delete entry.restoring; }
  }
  return { reconnectSession };
}
