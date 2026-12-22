import { catalogModels } from '../../../shared/policies/config-options.js';

export function createModelCatalog({ appSettings, persist }) {
function rememberModelCatalog(provider, data) {
  const options = catalogModels(data.configOptions);
  if (!options.length) return;
  appSettings.modelCatalogs ||= {};
  if (JSON.stringify(appSettings.modelCatalogs[provider]) === JSON.stringify(options)) return;
  appSettings.modelCatalogs[provider] = options;
  persist(appSettings);
}
  return rememberModelCatalog;
}
