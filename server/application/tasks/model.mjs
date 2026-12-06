import { ApplicationError } from '../../../shared/contracts/errors.js';
import { effortOption } from '../../../shared/policies/reasoning.js';

export function createModelService({ runner, conversations, providerSessions, save, publish, lifecycle, reconnectSession, saveConversations }) {
  async function change(item, sessionId, data) {
    const id = item.id;
    const entry = conversations.get(id)?.get(sessionId);
    if (sessionId === null) {
      const selected = await providerSessions.changeDefaultModel(item, data.value);
      if (selected) {
        item.settings.model = selected.model;
        if (selected.discoveredDefault) item.defaultModel = selected.model;
        save();
        if (selected.discoveredDefault) publish(id, 'model-options', selected.session);
        return { session: selected.session };
      }
    }
    if (!entry || entry.archivedAt) throw new ApplicationError('请先选择可用会话');
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在处理');

    return runner.start(id, sessionId, 'model', async () => {
      if (entry.disconnected) await reconnectSession(id, entry);
      const configId = data.configId || 'model';
      if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('当前任务进行中，请在任务结束后切换模型或思考深度');
      if (configId === 'model') await providerSessions.refreshModelOptions(item, entry, data.value);
      const option = entry.session.configOptions?.find(o => o.id === configId);
      const choices = (option?.options || []).flatMap(o => o.options || [o]);
      if (!choices.some(o => o.value === data.value)) throw new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
      const { result, reasoningEffort } = await providerSessions.setOption(item, entry, configId, data.value);
      if (result.ccrThreads) {
        entry.session.nativeSessionId = result.nativeSessionId;
        entry.session.ccrThreads = result.ccrThreads;
      }
      if (result.configOptions) entry.session.configOptions = result.configOptions;
      if (reasoningEffort !== undefined) entry.settings.reasoningEffort = reasoningEffort;
      if (configId === 'model') entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || data.value;
      if (configId !== 'model' && effortOption(entry.session.configOptions)?.id === configId) entry.settings.reasoningEffort = data.value;
      await saveConversations();
      return { result, session: entry.session };
    }, { taskId: data.requestId }).promise;
  }
  return { change };
}
