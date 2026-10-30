import { ApplicationError } from '../../../shared/contracts/errors.js';
import { extensions } from '../../../shared/policies/providers.js';

export function createCompactService({ runner, conversations, lifecycle, reconnectSession, initializations, operation, compaction, saveConversations, publish = () => {} }) {
  async function run(item, sessionId, data = {}) {
    const id = item.id, entry = conversations.get(id)?.get(sessionId);
    if (!entry || entry.archivedAt) throw new ApplicationError('请先选择可用会话');
    if (data.async && (typeof data.jobId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(data.jobId))) throw new ApplicationError('无效压缩任务编号', { status: 400, code: 'invalid_input' });
    const existing = compaction.get(id, sessionId);
    if (data.async && existing?.jobId === data.jobId) return existing;
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('请等待当前任务完成');
    const task = runner.start(id, sessionId, 'compact', async () => {
      if (entry.disconnected) await reconnectSession(id, entry);
      if (!extensions(initializations.get(id)).includes(operation(id, 'compact'))) throw new ApplicationError('当前 CLI 未提供压缩功能');
      entry.workState = { ...entry.workState, compactionBlocked: true };
      saveConversations();
      const outcome = await compaction.prepare(id, sessionId)();
      const packet = { sessionId, update: { sessionUpdate: 'fox_compaction', status: outcome.status, error: outcome.error } };
      (entry.events ||= []).push(packet);
      saveConversations();
      publish(id, 'acp-update', packet);
      return outcome;
    });
    if (data.async) return compaction.start(id, sessionId, data.jobId, () => task.promise);
    return task.promise;
  }
  return { run };
}
