import { kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';
import { extensions } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';

export function createTaskQueryActions({ runner, queueService, acpProcesses, conversations, sessions, kiroModelRefreshes, kiroModels, rpc, initializations, reconnectSession, operation, refreshKiroModels, queryAntigravityUsage }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'get-task') {
        const sessionId = query.get('sessionId'), taskId = query.get('taskId');
        const task = runner.get(id, sessionId, taskId) || queueService?.getTask?.(id, sessionId, taskId);
        return actionResult( task ? 200 : 404, task || { error: '任务不存在或已过期' });
      }
      if (command === 'model-options') {
        if (item.simulation || !acpProcesses.has(id)) return actionResult( 200, { configOptions: [] });
        if (['codex', 'deepseek', 'ccr', 'claude'].includes(item.provider)) return actionResult( 200, await rpc(id, 'fox/modelOptions', { cached: true, model: query.get('model') || (['ccr', 'claude'].includes(item.provider) ? item.settings.model : undefined), reasoningEffort: query.has('reasoningEffort') ? query.get('reasoningEffort') : item.settings.reasoningEffort }));
        if (!kiroModels.has(id) && !kiroModelRefreshes.has(id)) {
          const refresh = refreshKiroModels(item, acpProcesses.get(id).modelEnvironment, acpProcesses.get(id));
          kiroModelRefreshes.set(id, refresh);
          void refresh.finally(() => { if (kiroModelRefreshes.get(id) === refresh) kiroModelRefreshes.delete(id); });
        }
        await kiroModelRefreshes.get(id);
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
      if (command === 'usage') {
        if (item.provider === 'antigravity') return actionResult(200, { usage: await queryAntigravityUsage(item) });
        if (!extensions(initializations.get(id)).includes(operation(id, 'usage'))) return actionResult(409, { error: '当前 CLI 未提供用量查询' });
        const result = await rpc(id, operation(id, 'usage'), {}, 20000);
        if (!result?.success || !result.data) return actionResult( 502, { error: result?.message || '当前 CLI 未返回积分数据' });
        return actionResult( 200, { usage: result.data });
      }

  };
}
