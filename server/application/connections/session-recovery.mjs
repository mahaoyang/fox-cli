import { readContextUpdate } from '../../../shared/policies/context-usage/index.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { reconcileMountDelivery } from '../../domain/session-mounts.mjs';

// Configuration/status events do not imply that the CLI persisted a conversation.
const conversationEvents = new Set([
  'user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk',
  'tool_call', 'tool_call_update',
]);
// Own reconnect deduplication and rollback; provider adapters own native thread recovery.
export function createSessionRecovery({ checkWorkspace, acpProcesses, requireSessionCapability, providerSessions }) {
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
    checkWorkspace?.(entry.cwd);
    const previousEvents = entry.events;
    const hasTranscript = previousEvents.some(packet =>
      !packet.historyOnly && conversationEvents.has((packet.update || packet).sessionUpdate));
    const replay = entry.restoring = [];
    try {
      const savedOptions = acpProcesses.get(id).recoveryOptions?.(entry) ?? entry.session?.configOptions ?? [];
      const session = await providerSessions.load(id, entry, {
        allowEmpty: Boolean(entry.continuation) || !hasTranscript,
        skipHistory: hasTranscript,
      });
      await providerSessions.restoreSettings(id, session, savedOptions);
      if (hasTranscript) {
        const context = replay.findLast(packet => !packet.historyOnly &&
          readContextUpdate(packet.update || packet) !== undefined);
        if (context) entry.events = [...previousEvents, context];
      } else if (replay.length) {
        entry.events = [...previousEvents, ...replay];
      }
      reconcileMountDelivery(entry, entry.session, session);
      entry.session = session;
      entry.settings.model = session.configOptions?.find(o => o.id === 'model')?.currentValue || '';
      entry.settings.reasoningEffort = effortOption(session.configOptions)?.currentValue || '';
      delete entry.disconnected;
    } finally { delete entry.restoring; }
  }
  return { reconnectSession };
}
