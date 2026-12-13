import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { editHistory } from '../../domain/history.mjs';
import { appendStoredAcpEvent } from '../../domain/tool-history.mjs';
import { requestMountRefresh } from '../../domain/session-mounts.mjs';

const COMPACTION_STATUS = Object.freeze({
  summarization_completed: 'completed',
  summarization_failed: 'failed',
  summarization_cancelled: 'cancelled',
});

export function createNotificationHandler({ turnTiming, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish, answerPermission, contextChanged = () => {} }) {
  return (id, msg) => {
    if (msg.method === 'session/update') {
      const packet = msg.params || {};
      const update = packet.update;
      const meta = update?._meta?.fox || update?._meta?.kiro;
      let compactionStatus = null;
      if (!meta?.replay) {
        compactionStatus = update?.sessionUpdate === 'compaction_update'
          ? COMPACTION_STATUS[`summarization_${update.status}`]
          : update?.sessionUpdate === 'session_info_update' ? COMPACTION_STATUS[meta?.kind] : null;
        if (compactionStatus) {
          compactWaiters.get(`${id}:${packet.sessionId}`)?.({ status: compactionStatus, error: update.error || meta?.error || meta?.message });
        }
      }
      const entry = conversations.get(id)?.get(packet.sessionId);
      if (!entry || entry.archivedAt) return true;
      if (entry.restoring) {
        if (meta?.kind !== 'output_progress' && !meta?.live) appendStoredAcpEvent(entry.restoring, packet);
        return true;
      }
      // Live progress is only for open views; it is never stored in history.
      if (meta?.kind === 'output_progress' || meta?.live) {
        publish(id, 'acp-update', packet);
        return true;
      }
      if (!meta?.replay) turnTiming?.received(id, packet.sessionId, update?.sessionUpdate, update);
      if (compactionStatus === 'completed') requestMountRefresh(entry);
      editHistory(entry, events => appendStoredAcpEvent(events, packet));
      if (!meta?.replay) contextChanged(id, packet.sessionId);
      if (!meta?.replay && meta?.kind === 'summarization_completed' && typeof meta.conversationSummary === 'string' && meta.conversationSummary.trim()) {
        entry.transferCheckpoint = { summary: meta.conversationSummary, eventIndex: entry.events.length };
      }

      if (entry && update?.sessionUpdate === 'config_option_update') {
        entry.session.configOptions = update.configOptions;
      }
      publish(id, 'acp-update', packet);
      return true;
    }
    if (msg.method === 'session/request_permission') {
      if (!msg._meta?.fox?.agentManagedCancellation && cancellingPrompts.has(`${id}:${msg.params?.sessionId}`)) {
        answerPermission(id, msg.id, { outcome: 'cancelled' });
        return true;
      }
      const entry = conversations.get(id)?.get(msg.params?.sessionId);
      if (sessionTrustAllTools(entry)) {
        // Approve through the standard ACP options, scoped to this session.
        const options = msg.params?.options || [];
        const allow = options.find(option => option.kind === 'allow_once')
          || options.find(option => option.kind === 'allow_always');
        if (allow) {
          answerPermission(id, msg.id, { outcome: 'selected', optionId: allow.optionId });
          return true;
        }
      }
      permissionRequests.set(`${id}:${msg.id}`, {
        instanceId: id, requestId: msg.id, sessionId: msg.params?.sessionId,
      });
      publish(id, 'permission', { id: msg.id, params: msg.params });
      return true;
    }
    if (msg.method === '_kiro/openExternalUrl') {
      publish(id, 'external-url', msg.params || {});
      return true;
    }
    return false;
  };
}
