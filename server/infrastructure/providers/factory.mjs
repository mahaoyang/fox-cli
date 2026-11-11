// Factory uses standard ACP. Keep Fox/Kiro-only lifecycle fields off the wire,
// and bridge the older ACP model API when configOptions are not advertised.
export function createFactoryAdapter(processes, { usage } = {}) {
  const sessions = new Map();
  const call = processes.call.bind(processes);
  function normalize(result, sessionId) {
    if (!result || typeof result !== 'object') return result;
    if (!result.configOptions?.some(option => option.id === 'model') && result.models?.availableModels?.length) {
      result.configOptions = [...(result.configOptions || []), {
        id: 'model', name: '模型', category: 'model', type: 'select',
        currentValue: result.models.currentModelId,
        options: result.models.availableModels.map(model => ({ value: model.modelId, name: model.name || model.modelId, description: model.description })),
        _meta: { fox: { legacyModel: true } },
      }];
    }
    if (sessionId) sessions.set(sessionId, result);
    return result;
  }
  processes.call = async (method, params = {}) => {
    if (method === 'account/usage' && usage) return { success: true, data: await usage() };
    if (method === 'session/new' || method === 'session/load') {
      const result = await call(method, {
        cwd: params.cwd, mcpServers: params.mcpServers || [],
        ...(method === 'session/load' ? { sessionId: params.sessionId } : {}),
      });
      return normalize(result, result.sessionId || params.sessionId);
    }
    if (method === 'session/set_config_option' && params.configId === 'model') {
      const session = sessions.get(params.sessionId);
      const option = session?.configOptions?.find(option => option.id === 'model');
      if (option?._meta?.fox?.legacyModel) {
        await call('session/set_model', { sessionId: params.sessionId, modelId: params.value });
        const next = { ...session, configOptions: session.configOptions.map(option => option.id === 'model' ? { ...option, currentValue: params.value } : option) };
        Object.assign(session, next);
        sessions.set(params.sessionId, session);
        return { configOptions: next.configOptions };
      }
    }
    const result = await call(method, params);
    if (method === 'initialize' && usage) {
      const caps = result.agentCapabilities ||= {}; caps._meta ||= {}; caps._meta.fox ||= {};
      caps._meta.fox.extensionMethods = [...(caps._meta.fox.extensionMethods || []), 'account/usage'];
    }
    if (result?.configOptions && sessions.has(params.sessionId)) {
      sessions.set(params.sessionId, { ...sessions.get(params.sessionId), configOptions: result.configOptions });
    }
    if (method === 'session/close') sessions.delete(params.sessionId);
    return result;
  };
  return processes;
}
