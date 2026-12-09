import { agentContextParams } from '../../../shared/policies/agent-features.js';
import { actionResult } from '../result.mjs';

export function createTaskQueryActions({ runner, queueService, providerSessions, conversations, sessions, rpc, reconnectSession, operation }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'get-task') {
        const sessionId = query.get('sessionId'), taskId = query.get('taskId');
        const task = runner.get(id, sessionId, taskId) || queueService?.getTask?.(id, sessionId, taskId);
        return actionResult( task ? 200 : 404, task || { error: '任务不存在或已过期' });
      }
      if (command === 'model-options') {
        const model = query.get('model') || undefined;
        const effort = query.has('reasoningEffort') ? query.get('reasoningEffort') : item.settings.reasoningEffort;
        return actionResult(200, await providerSessions.modelOptions(item, { model, effort, entries: conversations.get(id)?.values() }));
      }

      if (command === 'context') {
        const data = input; const sessionId = data.sessionId || sessions.get(id);
        const entry = conversations.get(id)?.get(sessionId);
        if (!entry) return actionResult( 409, { error: '请先创建会话' });
        if (entry.disconnected) await reconnectSession(id, entry);
        const method = operation(id, 'context', sessionId);
        if (!method) return actionResult( 409, { error: '当前 CLI 未提供上下文查询' });
        const result = await rpc(id, method, agentContextParams(method, sessionId), 20000);
        return actionResult( 200, { result });
      }

  };
}
