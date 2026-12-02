import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { effortOption } from '../../../shared/policies/reasoning.js';

export function createModelService({ runner, conversations, acpProcesses, rpc, save, kiroModelRefreshes, kiroModels, publish, lifecycle, reconnectSession, saveConversations }) {
  async function change(item, sessionId, data) {
    const id = item.id;
    const entry = conversations.get(id)?.get(sessionId);
    if (!entry && ['deepseek', 'ccr', 'claude'].includes(item.provider) && !item.simulation && acpProcesses.has(id)) {
      const catalog = await rpc(id, 'fox/modelOptions', { model: data.value });
      if (!catalog.configOptions[0].options.some(o => o.value === data.value)) throw new ApplicationError('模型不在当前可用列表中');
      item.settings.model = data.value; save(); return { session: catalog };
    }
    if (!entry && item.provider === 'codex' && !item.simulation && acpProcesses.has(id)) {
      const result = await rpc(id, 'fox/setDefaultModel', { value: data.value });
      item.settings.model = result.configOptions?.find(o => o.id === 'model')?.currentValue || data.value; save();
      return { session: result };
    }
    if (!entry && item.provider === 'kiro' && !item.simulation && acpProcesses.has(id)) {
      await kiroModelRefreshes.get(id);
      const options = kiroModels.get(id)?.configOptions?.[0];
      if (!options?.options.some(option => option.value === data.value)) throw new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
      item.settings.model = data.value; item.defaultModel = data.value; save(); options.currentValue = data.value;
      publish(id, 'model-options', kiroModels.get(id));
      return { session: kiroModels.get(id) };
    }
    if (!entry || entry.archivedAt) throw new ApplicationError('请先选择可用会话');
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在处理');

    return runner.start(id, sessionId, 'model', async () => {
      if (entry.disconnected) await reconnectSession(id, entry);
      const configId = data.configId || 'model';
      if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('当前任务进行中，请在任务结束后切换模型或思考深度');
      // Codex model discovery runs in the background at startup. The UI can
      // still show its cached list while a new session has an empty snapshot;
      // refresh authoritative options before validating that selection.
      if (configId === 'model' && item.provider === 'ccr' && !item.simulation) {
        const current = entry.session.configOptions || [];
        const model = current.find(o => o.id === 'model');
        const catalog = await rpc(id, 'fox/modelOptions', { model: model?.currentValue });
        entry.session.configOptions = [catalog.configOptions[0], ...current.filter(o => o.id !== 'model')];
      } else if (configId === 'model' && item.provider === 'codex') {
        const fresh = await rpc(id, 'fox/modelOptions', { sessionId });
        if (fresh.configOptions) entry.session.configOptions = fresh.configOptions;
      } else if (configId === 'model' && item.provider === 'kiro' && !item.simulation) {
        await kiroModelRefreshes.get(id);
        const catalog = kiroModels.get(id)?.configOptions?.find(o => o.id === 'model');
        if (catalog?.options?.some(o => o.value === data.value)) {
          const previous = entry.session.configOptions || [];
          const current = previous.find(o => o.id === 'model');
          entry.session.configOptions = [
            ...previous.filter(o => o.id !== 'model'),
            { ...catalog, currentValue: current?.currentValue || catalog.currentValue },
          ];
        }
      }
      const option = entry.session.configOptions?.find(o => o.id === configId);
      const choices = (option?.options || []).flatMap(o => o.options || [o]);
      if (!choices.some(o => o.value === data.value)) throw new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
      const result = await rpc(id, 'session/set_config_option', { sessionId, configId, value: data.value, ...(item.provider === 'ccr' && sessionTrustAllTools(entry) ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}) });
      if (result.ccrThreads) {
        entry.session.nativeSessionId = result.nativeSessionId;
        entry.session.ccrThreads = result.ccrThreads;
      }
      if (result.configOptions) entry.session.configOptions = result.configOptions;
      if (configId === 'model' && item.provider === 'ccr') entry.settings.reasoningEffort = effortOption(entry.session.configOptions)?.currentValue || '';
      if (configId === 'model') entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || data.value;
      if (configId !== 'model' && effortOption(entry.session.configOptions)?.id === configId) entry.settings.reasoningEffort = data.value;
      await saveConversations();
      return { result, session: entry.session };
    }).promise;
  }
  return { change };
}
