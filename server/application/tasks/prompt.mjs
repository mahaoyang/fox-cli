import { appendHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { transferReferences } from '../sessions/transfer-references.mjs';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { promptBlocks } from '../../infrastructure/files/attachments.mjs';

export function createPromptService({ runner, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish }) {
  function start(item, sessionId, data) {
    const id = item.id, entry = conversations.get(id)?.get(sessionId), content = String(data.text || '').trim();
    if (!sessionId) throw new ApplicationError('请先创建会话');
    if (!content) throw new ApplicationError('请输入内容', { code: 'invalid_input', status: 400 });
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在切换或管理操作中，请稍后重试', { code: 'session_busy' });
    return runner.start(id, sessionId, 'prompt', async () => {
      try {
        if (entry.disconnected) {
          try { await reconnectSession(id, entry); }
          catch (error) { if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' }; throw error; }
        }
        if (entry.continuation) {
          const references = await transferReferences(entry);
          preparePendingTransfer(entry, references);
          const plan = buildTransferContext({ ...entry, transferReferences: references });
          Object.assign(entry, { continuation: plan.context, continuationVersion: TRANSFER_PROTOCOL_VERSION, transferSeed: plan.seed, transferReferences: references, transferContextInfo: plan.info });
        }
        const capabilities = { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || { image: false }), provider: item.provider };
        const blocks = await promptBlocks(content, entry, capabilities);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const queueCommandId = data.queueCommandId;
        const priorPacket = queueCommandId && entry.events?.some(event => event.update?._meta?.foxQueueCommandId === queueCommandId);
        if (!priorPacket) {
          const packet = { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content }, ...(queueCommandId ? { _meta: { foxQueueCommandId: queueCommandId } } : {}) } };
          appendHistory(entry, packet);
          publish(id, 'acp-update', packet);
        }
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        // ACP prompt has no separate acceptance acknowledgement. Consume queued
        // work after a successful response. The queue consumer records errors
        // separately and advances without automatically repeating a failed item.
        data.onAccepted?.();
        delete entry.continuation;
        return result;
      } finally {
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start };
}
