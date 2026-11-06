import { appendHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { transferReferences } from '../sessions/transfer-references.mjs';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { promptBlocks } from '../../infrastructure/files/attachments.mjs';

export function createPromptService({ creditMeter = null, runner, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish }) {
  function start(item, sessionId, data) {
    const id = item.id, entry = conversations.get(id)?.get(sessionId), content = String(data.text || '').trim();
    if (!sessionId) throw new ApplicationError('请先创建会话');
    if (!content) throw new ApplicationError('请输入内容', { code: 'invalid_input', status: 400 });
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在切换或管理操作中，请稍后重试', { code: 'session_busy' });
    return runner.start(id, sessionId, 'prompt', async () => {
      let meter = null, from = 0;
      try {
        if (entry.disconnected) await reconnectSession(id, entry);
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
        entry.workState = { ...entry.workState, compactionBlocked: false };
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        meter = creditMeter?.begin(id); from = entry.events.length;
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        // ACP prompt has no separate acceptance acknowledgement. Consume queued
        // work only after a successful response; explicit provider rejection
        // leaves the same command at the head for backoff and retry.
        data.onAccepted?.();
        delete entry.continuation;
        return result;
      } finally {
        // Normal turns carry the CLI's own figure; only turns without one are measured.
        if (meter) creditMeter.measure(meter, id, sessionId, entry, 'turn', creditMeter.turnReported(entry, from));
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start };
}
