import { applySessionOptions, optionChoices } from '../../../shared/policies/config-options.js';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { reconcileMountDelivery } from '../../domain/session-mounts.mjs';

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
      if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('当前任务进行中，请在任务结束后切换模型、思考深度或速度');
      if (configId === 'model') await providerSessions.refreshModelOptions(item, entry, data.value);
      const option = entry.session.configOptions?.find(o => o.id === configId);
      const choices = optionChoices(option);
      if (!choices.some(o => o.value === data.value)) throw new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
      const { executionClient, nativeSessionId, ccrThreads } = entry.session;
      let selection;
      try {
        selection = await providerSessions.setOption(item, entry, configId, data.value);
      } catch (error) {
        if (error.rpcRejected) throw new ApplicationError(error.message, { code: 'model_option_rejected' });
        throw error;
      }
      const { result, reasoningEffort } = selection;
      applySessionOptions(entry.session, result);
      reconcileMountDelivery(entry, { executionClient, nativeSessionId, ccrThreads }, entry.session);
      if (reasoningEffort !== undefined) entry.settings.reasoningEffort = reasoningEffort;
      if (configId === 'model') entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || data.value;
      if (configId !== 'model' && effortOption(entry.session.configOptions)?.id === configId) entry.settings.reasoningEffort = data.value;
      await saveConversations();
      return { result, session: entry.session };
    }, { taskId: data.requestId }).promise;
  }
  return { change };
}
