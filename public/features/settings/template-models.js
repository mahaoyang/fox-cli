import { catalogModels } from '../../../shared/policies/config-options.js';
import { esc } from '../../ui/dom.js';
import { api } from '../../core/api.js';
// Reuse live CLI catalogs without connecting accounts or downloading runtimes.
export async function templateModels(provider, saved = '', profileId) {
  const [{ instances }, settings] = await Promise.all([api('/api/state', 'GET', undefined, { timeout: 5000 }), api('/api/settings', 'GET', undefined, { timeout: 5000 })]);
  const profiles = instances.filter(i => i.provider === provider && !i.simulation && (!profileId || i.id === profileId));
  const results = await Promise.allSettled(profiles.map(i => api(`/api/instances/${i.id}/model-options`, 'GET', undefined, { timeout: 1500 })));
  const models = new Map((settings.settings.modelCatalogs?.[provider] || []).filter(m => m.value !== 'simulation').map(m => [m.value, m.name]));
  const addModels = configOptions => {
    for (const model of catalogModels(configOptions)) models.set(model.value, model.name);
  };
  for (const profile of profiles) {
    for (const entry of profile.conversations || []) addModels(entry.session?.configOptions);
  }
  for (const result of results) {
    if (result.status === 'fulfilled') addModels(result.value.configOptions);
  }
  if (saved && saved !== 'simulation' && !models.has(saved)) models.set(saved, saved + (models.size ? '（不可用时使用 CLI 默认）' : '（连接后校验）'));
  return `<option value="">CLI 默认</option>` + [...models].map(([id, name]) => `<option value="${esc(id)}" ${id === saved ? 'selected' : ''}>${esc(name)}</option>`).join('');
}
