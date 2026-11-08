import { appendHistory } from '../../domain/history.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { extensions } from '../../../shared/policies/providers.js';
import { buildTransferContext } from '../sessions/transfer-context.mjs';
import { transferReferences } from '../sessions/transfer-references.mjs';

export function createCompactService({ runner, conversations, lifecycle, reconnectSession, initializations, operation, compaction, rpc, saveConversations, publish = () => {} }) {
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
      await saveConversations();
      const outcome = await compaction.prepare(id, sessionId)();
      if (outcome.status === 'completed') {
        const references = await transferReferences(entry);
        const checkpoint = buildTransferContext({ ...entry, transferReferences: references });
        entry.continuation = checkpoint.context;
        entry.continuationVersion = checkpoint.info.version;
        entry.continuationKind = 'compaction';
        entry.transferSeed = checkpoint.seed;
        entry.transferReferences = references;
        entry.transferContextInfo = checkpoint.info;
      }
      const packet = { sessionId, update: { sessionUpdate: 'fox_compaction', status: outcome.status, error: outcome.error } };
      appendHistory(entry, packet);
      await saveConversations();
      publish(id, 'acp-update', packet);
      if (outcome.status === 'completed' && ['codex', 'deepseek'].includes(item.provider)) {
        const methods = extensions(initializations.get(id));
        // One refresh per successful compaction. A query failure must not undo it.
        await Promise.allSettled(['context', 'usage'].map(async feature => {
          const method = operation(id, feature);
          if (!methods.includes(method)) return;
          const result = await rpc(id, method, feature === 'context' ? { sessionId } : {}, 20000);
          if (feature === 'usage' && result?.success && result.data) publish(id, 'account-usage', result.data);
        }));
      }
      return outcome;
    });
    if (data.async) return compaction.start(id, sessionId, data.jobId, () => task.promise);
    return task.promise;
  }
  return { run };
}
