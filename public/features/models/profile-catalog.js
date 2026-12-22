import { modelChoices as configModelChoices } from '../../../shared/policies/config-options.js';
import { api } from '../../modules/api.js';
import { $, toast } from '../../modules/ui.js';

export function createProfileModelCatalog({ state, conversationScope, setConfigOptions, rebuildCommands, openModels }) {
  async function refreshProfileModels(item) {
    if (!item || state.selected !== item.id) return;
    void refreshCliDefault(item);
    const hasModels = () => state.configOptions.some(o => o.id === 'model' && o.options?.length);
    // A saved session whose options have not loaded yet still needs the profile catalog, so the model is switchable at once.
    const refreshSession = item.sessionId && ['ccr', 'claude'].includes(item.provider);
    if (item.simulation || item.status !== 'running' || (item.sessionId && hasModels() && !refreshSession)) return;
    const current = conversationScope.latest('profile-models');
    const sessionId = item.sessionId;
    try {
      const data = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(item.settings.model || '')}`);
      if (!current()) return;
      const catalog = data.configOptions?.find(o => o.id === 'model' && o.options?.length);
      if (!catalog) return;
      if (refreshSession && (item.provider === 'ccr' || hasModels())) {
        const current = state.configOptions.find(o => o.id === 'model');
        if (JSON.stringify(current?.options) === JSON.stringify(catalog.options)) return;
        setConfigOptions([{ ...catalog, currentValue: current?.currentValue || catalog.currentValue }, ...state.configOptions.filter(o => o.id !== 'model')]);
      } else {
        if (sessionId && hasModels()) return;
        setConfigOptions(data.configOptions);
      }
      rebuildCommands();
      if (document.querySelector('.model-surface:not(.hidden)')) openModels();
    } catch (error) {
      if (current()) toast(error, { prefix: '模型列表加载失败：', suffix: '' });
    }
  }
  // Session options come from ACP and omit the CLI default; the profile catalog (--list-models) knows it.
  const cliDefaultModels = new Map();
  function modelChoices() {
    const defaultModel = cliDefaultModels.get(state.selected);
    return configModelChoices(state.configOptions).map(o => defaultModel && o.isDefault === undefined && o.value === defaultModel ? { ...o, isDefault: true } : o);
  }
  async function refreshCliDefault(item) {
    if (!item || item.simulation || ['codex', 'claude'].includes(item.provider) || item.status !== 'running') return;
    const current = conversationScope.latest('cli-model-default');
    try {
      const data = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(item.settings.model || '')}`);
      if (!current()) return;
      const value = configModelChoices(data.configOptions || []).find(o => o.isDefault === true)?.value;
      if (!value || cliDefaultModels.get(item.id) === value) return;
      cliDefaultModels.set(item.id, value);
      if (state.selected === item.id && document.querySelector('.model-surface:not(.hidden)')) openModels();
    } catch {}
  }
  return { modelChoices, refreshProfileModels };
}
