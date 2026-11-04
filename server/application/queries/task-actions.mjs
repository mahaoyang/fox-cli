import { mergeKiroModelCatalog, kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';
import { extensions } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';

export function createTaskQueryActions({ runner, acpProcesses, conversations, sessions, kiroModelRefreshes, kiroModels, rpc, initializations, reconnectSession, operation, refreshKiroModels }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'get-task') {
        const task = runner.get(id, query.get('sessionId'), query.get('taskId'));
        return actionResult( task ? 200 : 404, task || { error: '任务不存在或已过期' });
      }
      if (command === 'model-options') {
        if (item.simulation || !acpProcesses.has(id)) return actionResult( 200, { configOptions: [] });
        if (item.provider === 'codex') return actionResult( 200, await rpc(id, 'fox/modelOptions', { cached: true, model: query.get('model') || undefined, reasoningEffort: query.has('reasoningEffort') ? query.get('reasoningEffort') : item.settings.reasoningEffort }));
        if (!kiroModels.has(id) && !kiroModelRefreshes.has(id)) {
          const refresh = refreshKiroModels(item, acpProcesses.get(id).modelEnvironment, acpProcesses.get(id));
          kiroModelRefreshes.set(id, refresh);
          void refresh.finally(() => { if (kiroModelRefreshes.get(id) === refresh) kiroModelRefreshes.delete(id); });
        }
        await kiroModelRefreshes.get(id);
        const processRef = acpProcesses.get(id);
        if (extensions(initializations.get(id)).includes('_kiro/config/template')) {
          try {
            const template = await rpc(id, '_kiro/config/template', {}, 20000);
            if (acpProcesses.get(id) === processRef) kiroModels.set(id, mergeKiroModelCatalog(kiroModels.get(id), template));
          } catch { /* Keep the model list usable when capability discovery fails. */ }
        }
        return actionResult( 200, kiroModelOptions(kiroModels.get(id), conversations.get(id)?.values(), query.get('model') || item.settings.model, query.has('reasoningEffort') ? query.get('reasoningEffort') : item.settings.reasoningEffort));
      }

      if (command === 'context') {
        const data = input; const sessionId = data.sessionId || sessions.get(id);
        const entry = conversations.get(id)?.get(sessionId);
        if (!entry) return actionResult( 409, { error: '请先创建会话' });
        if (entry.disconnected) await reconnectSession(id, entry);
        const methods = extensions(initializations.get(id));
        if (!methods.includes(operation(id, 'context'))) return actionResult( 409, { error: '当前 CLI 未提供上下文查询' });
        const result = await rpc(id, operation(id, 'context'), { sessionId, ...(item.provider === 'kiro' ? { subcommand: 'show' } : {}) }, 20000);
        return actionResult( 200, { result });
      }
      // Some V3 builds implement this read-only endpoint without advertising it.

      if (command === 'usage') {
        const result = await rpc(id, operation(id, 'usage'), {}, 20000);
        if (!result?.success || !result.data) return actionResult( 502, { error: result?.message || '当前 CLI 未返回积分数据' });
        return actionResult( 200, { usage: result.data });
      }

  };
}
