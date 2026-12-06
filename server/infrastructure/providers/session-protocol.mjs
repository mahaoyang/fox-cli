import { ApplicationError } from '../../../shared/contracts/errors.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';

const modelOption = session => session?.configOptions?.find(option => option.id === 'model');

export function createProviderSessionProtocol({ rpc, acpProcesses, kiroModels, kiroModelRefreshes }) {
  async function restoreOption(id, session, configId, value) {
    const option = session.configOptions?.find(option => option.id === configId);
    if (!value || !option || option.currentValue === value) return;
    if (!(option.options || []).flatMap(choice => choice.options || [choice]).some(choice => choice.value === value)) return;
    const result = await rpc(id, 'session/set_config_option', { sessionId: session.sessionId, configId, value });
    if (result.configOptions) session.configOptions = result.configOptions;
  }

  async function prepareCreate(item, model) {
    if (model && (!item.provider || item.provider === 'kiro') && !item.simulation) await kiroModelRefreshes.get(item.id);
  }

  async function create(item, cwd, settings) {
    const { id, provider } = item;
    const nativeModel = ['codex', 'deepseek', 'ccr', 'claude'].includes(provider) ? settings.model || undefined : undefined;
    const modelId = provider !== 'codex' && modelOption(kiroModels.get(id))?.options?.some(option => option.value === settings.model)
      ? settings.model : undefined;
    const kiro = { ...(settings.trustAllTools ? { policyPreset: ['allow-all'] } : {}), ...(modelId ? { modelId } : {}) };
    return { ...await rpc(id, 'session/new', {
      cwd, model: nativeModel, reasoningEffort: settings.reasoningEffort || undefined, mcpServers: [],
      ...(Object.keys(kiro).length ? { _meta: { kiro } } : {}),
    }), cwd };
  }

  async function applyCreationSettings(id, session, settings) {
    await restoreOption(id, session, 'model', settings.model);
    const depth = effortOption(session.configOptions);
    if (depth) await restoreOption(id, session, depth.id, settings.reasoningEffort);
  }

  async function load(id, entry, { allowEmpty }) {
    const { sessionId, cwd, session } = entry;
    const ccrThreads = session?.ccrThreads;
    const switchedToCodex = Boolean(ccrThreads?.claude && ccrThreads.codex === session.nativeSessionId);
    return { ...await rpc(id, 'session/load', {
      sessionId, cwd, nativeSessionId: session?.nativeSessionId, ccrThreads,
      reasoningEffort: effortOption(session?.configOptions)?.currentValue || entry.settings?.reasoningEffort || undefined,
      model: modelOption(session)?.currentValue,
      allowEmpty: allowEmpty || switchedToCodex, mcpServers: [],
      ...(sessionTrustAllTools(entry) ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}),
    }), sessionId, cwd };
  }

  async function restoreSettings(id, session, savedOptions) {
    await restoreOption(id, session, 'model', modelOption({ configOptions: savedOptions })?.currentValue);
    for (const option of savedOptions) {
      if (option.id !== 'model') await restoreOption(id, session, option.id, option.currentValue);
    }
  }

  async function changeDefaultModel(item, value) {
    const { id } = item;
    if (['deepseek', 'ccr', 'claude'].includes(item.provider) && !item.simulation && acpProcesses.has(id)) {
      const catalog = await rpc(id, 'fox/modelOptions', { model: value });
      if (!catalog.configOptions[0].options.some(o => o.value === value)) throw new ApplicationError('模型不在当前可用列表中');
      return { model: value, session: catalog };
    }
    if (item.provider === 'codex' && !item.simulation && acpProcesses.has(id)) {
      const result = await rpc(id, 'fox/setDefaultModel', { value });
      return { model: modelOption(result)?.currentValue || value, session: result };
    }
    if (item.provider === 'kiro' && !item.simulation && acpProcesses.has(id)) {
      await kiroModelRefreshes.get(id);
      const options = kiroModels.get(id)?.configOptions?.[0];
      if (!options?.options.some(option => option.value === value)) throw new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
      options.currentValue = value;
      return { model: value, session: kiroModels.get(id), discoveredDefault: true };
    }
    return null;
  }

  async function refreshModelOptions(item, entry, value) {
    const { id } = item, { sessionId } = entry;
    // Codex model discovery runs in the background at startup. The UI can
    // still show its cached list while a new session has an empty snapshot;
    // refresh authoritative options before validating that selection.
    if (item.provider === 'ccr' && !item.simulation) {
      const current = entry.session.configOptions || [];
      const model = current.find(o => o.id === 'model');
      const catalog = await rpc(id, 'fox/modelOptions', { model: model?.currentValue });
      entry.session.configOptions = [catalog.configOptions[0], ...current.filter(o => o.id !== 'model')];
    } else if (item.provider === 'codex') {
      const fresh = await rpc(id, 'fox/modelOptions', { sessionId });
      if (fresh.configOptions) entry.session.configOptions = fresh.configOptions;
    } else if (item.provider === 'kiro' && !item.simulation) {
      await kiroModelRefreshes.get(id);
      const catalog = kiroModels.get(id)?.configOptions?.find(o => o.id === 'model');
      if (catalog?.options?.some(o => o.value === value)) {
        const previous = entry.session.configOptions || [];
        const current = previous.find(o => o.id === 'model');
        entry.session.configOptions = [
          ...previous.filter(o => o.id !== 'model'),
          { ...catalog, currentValue: current?.currentValue || catalog.currentValue },
        ];
      }
    }
  }

  async function setOption(item, entry, configId, value) {
    const trust = item.provider === 'ccr' && sessionTrustAllTools(entry);
    const result = await rpc(item.id, 'session/set_config_option', {
      sessionId: entry.sessionId, configId, value,
      ...(trust ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}),
    });
    const options = result.configOptions || entry.session.configOptions;
    const resetEffort = item.provider === 'ccr' && configId === 'model';
    return { result, ...(resetEffort ? { reasoningEffort: effortOption(options)?.currentValue || '' } : {}) };
  }

  return { changeDefaultModel, refreshModelOptions, setOption, prepareCreate, create, applyCreationSettings, load, restoreSettings };
}
