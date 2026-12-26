import { applySessionOptions, optionChoices } from '../../../shared/policies/config-options.js';
import { createProviderModelProtocol } from './model-protocol.mjs';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { speedOption } from '../../../shared/policies/speed.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';

const modelOption = session => session?.configOptions?.find(option => option.id === 'model');

export function createProviderSessionProtocol({ rpc, acpProcesses, kiroModels, kiroModelRefreshes, refreshKiroModels }) {
  const models = createProviderModelProtocol({ rpc, acpProcesses, kiroModels, kiroModelRefreshes, refreshKiroModels });
  async function restoreOption(id, session, configId, value) {
    const option = session.configOptions?.find(option => option.id === configId);
    if (!value || !option || option.currentValue === value) return;
    if (!optionChoices(option).some(choice => choice.value === value)) return;
    const result = await rpc(id, 'session/set_config_option', { sessionId: session.sessionId, configId, value });
    applySessionOptions(session, result);
  }

  async function prepareCreate(item, model, { transfer = false } = {}) {
    if ((model || transfer) && (!item.provider || item.provider === 'kiro') && !item.simulation) await kiroModelRefreshes.get(item.id);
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

  async function load(id, entry, { allowEmpty, skipHistory } = {}) {
    const { sessionId, cwd, session } = entry;
    const ccrThreads = session?.ccrThreads;
    const switchedToCodex = Boolean(ccrThreads?.claude && ccrThreads.codex === session.nativeSessionId);
    return { ...await rpc(id, 'session/load', {
      sessionId, cwd, nativeSessionId: session?.nativeSessionId, ccrThreads, executionClient: session?.executionClient,
      reasoningEffort: effortOption(session?.configOptions)?.currentValue || entry.settings?.reasoningEffort || undefined,
      speed: speedOption(session?.configOptions)?.currentValue,
      model: modelOption(session)?.currentValue,
      allowEmpty: allowEmpty || switchedToCodex, mcpServers: [],
      foxBackgroundTool: session?.foxBackgroundTool,
      ...(session?.foxExpertTool && { foxExpertTool: session.foxExpertTool }),
      skipHistory: skipHistory === true,
      ...(sessionTrustAllTools(entry) ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}),
    }), sessionId, cwd };
  }

  async function restoreSettings(id, session, savedOptions) {
    await restoreOption(id, session, 'model', modelOption({ configOptions: savedOptions })?.currentValue);
    for (const option of savedOptions) {
      if (option.id !== 'model') await restoreOption(id, session, option.id, option.currentValue);
    }
  }

  return { ...models, prepareCreate, create, applyCreationSettings, load, restoreSettings };
}
