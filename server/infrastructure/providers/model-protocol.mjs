import { ApplicationError } from '../../../shared/contracts/errors.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { speedOption } from '../../../shared/policies/speed.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';

const modelOption = session => session?.configOptions?.find(option => option.id === 'model');
const hasModel = (option, value) => option?.options?.flatMap(choice => choice.options || [choice]).some(choice => choice.value === value);
const invalidModel = () => new ApplicationError('模型不在当前可用列表中', { code: 'invalid_input', status: 400 });
const rpcCatalogs = new Map([
  ['codex', { defaultRpc: true, session: 'thread' }],
  ['claude', { accountDefault: true, session: 'settings' }],
  ['ccr', { accountDefault: true, session: 'catalog' }],
  ['deepseek', {}],
]);

export function createProviderModelProtocol({ rpc, acpProcesses, kiroModels, kiroModelRefreshes, refreshKiroModels }) {
  async function modelOptions(item, { model, effort, entries }) {
    const { id, provider } = item;
    const process = acpProcesses.get(id);
    if (item.simulation || !process) return { configOptions: [] };
    const catalog = rpcCatalogs.get(provider);
    if (catalog) return rpc(id, 'fox/modelOptions', {
      cached: true, model: model || (catalog.accountDefault ? item.settings.model : undefined), reasoningEffort: effort,
    });
    if (provider && provider !== 'kiro') return { configOptions: [] };
    if (!kiroModels.has(id) && !kiroModelRefreshes.has(id)) {
      const refresh = refreshKiroModels(item, process.modelEnvironment, process);
      kiroModelRefreshes.set(id, refresh);
      const clear = () => { if (kiroModelRefreshes.get(id) === refresh) kiroModelRefreshes.delete(id); };
      void refresh.then(clear, clear);
    }
    await kiroModelRefreshes.get(id);
    return kiroModelOptions(kiroModels.get(id), entries, model || item.settings.model, effort);
  }

  async function changeDefaultModel(item, value) {
    const { id } = item;
    const policy = rpcCatalogs.get(item.provider);
    if (policy && !policy.defaultRpc && !item.simulation && acpProcesses.has(id)) {
      const catalog = await rpc(id, 'fox/modelOptions', { model: value });
      if (!hasModel(modelOption(catalog), value)) throw invalidModel();
      return { model: value, session: catalog };
    }
    if (policy?.defaultRpc && !item.simulation && acpProcesses.has(id)) {
      const result = await rpc(id, 'fox/setDefaultModel', { value });
      return { model: modelOption(result)?.currentValue || value, session: result };
    }
    if ((!item.provider || item.provider === 'kiro') && !item.simulation && acpProcesses.has(id)) {
      await kiroModelRefreshes.get(id);
      const options = modelOption(kiroModels.get(id));
      if (!hasModel(options, value)) throw invalidModel();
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
    const source = rpcCatalogs.get(item.provider)?.session;
    if (source === 'catalog' && !item.simulation) {
      const current = entry.session.configOptions || [];
      const model = current.find(o => o.id === 'model');
      const catalog = await rpc(id, 'fox/modelOptions', { model: model?.currentValue });
      const refreshed = modelOption(catalog);
      if (refreshed) entry.session.configOptions = [refreshed, ...current.filter(o => o.id !== 'model')];
    } else if (source === 'settings' && !item.simulation) {
      const fresh = await rpc(id, 'fox/modelOptions', {
        model: modelOption(entry.session)?.currentValue,
        reasoningEffort: effortOption(entry.session.configOptions)?.currentValue,
        speed: speedOption(entry.session.configOptions)?.currentValue,
      });
      if (fresh.configOptions) entry.session.configOptions = fresh.configOptions;
    } else if (source === 'thread') {
      const fresh = await rpc(id, 'fox/modelOptions', { sessionId });
      if (fresh.configOptions) entry.session.configOptions = fresh.configOptions;
    } else if ((!item.provider || item.provider === 'kiro') && !item.simulation) {
      await kiroModelRefreshes.get(id);
      const catalog = modelOption(kiroModels.get(id));
      if (hasModel(catalog, value)) {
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
    const resetEffort = ['ccr', 'claude'].includes(item.provider) && configId === 'model';
    return { result, ...(resetEffort ? { reasoningEffort: effortOption(options)?.currentValue || '' } : {}) };
  }

  return { modelOptions, changeDefaultModel, refreshModelOptions, setOption };
}
