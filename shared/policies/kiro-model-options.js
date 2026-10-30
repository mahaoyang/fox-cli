import { optionChoices } from './config-options.js';

// The session-free ACP template carries capabilities that --list-models omits.
export function mergeKiroModelCatalog(catalog, template) {
  const source = catalog?.configOptions?.find(o => o.id === 'model');
  const advertised = template?.configOptions?.find(o => o.id === 'model');
  if (!advertised) return catalog;
  if (!source) return { configOptions: [advertised] };
  const known = new Map(optionChoices(advertised).map(o => [o.value, o]));
  const options = optionChoices(source).map(choice => {
    const metadata = known.get(choice.value)?._meta?.kiro;
    known.delete(choice.value);
    return metadata ? { ...choice, _meta: { ...choice._meta, kiro: { ...choice._meta?.kiro, ...metadata } } } : choice;
  });
  options.push(...known.values());
  return { ...catalog, configOptions: [{ ...source, options }] };
}

// Effort support comes from Kiro's ACP model metadata, never from model names.
export function kiroModelOptions(catalog, conversations, model, effort) {
  const advertised = new Map();
  for (const entry of conversations || []) {
    for (const choice of optionChoices(entry.session?.configOptions?.find(o => o.id === 'model'))) {
      if (choice._meta?.kiro) advertised.set(choice.value, choice);
    }
  }
  const source = catalog?.configOptions?.find(o => o.id === 'model');
  if (!source) return catalog || { configOptions: [] };
  const options = optionChoices(source).map(choice => {
    const known = choice._meta?.kiro?.hasEffort === undefined ? advertised.get(choice.value) : null;
    return known ? { ...choice, _meta: { ...choice._meta, kiro: { ...choice._meta?.kiro, ...known._meta.kiro } } } : choice;
  });
  const currentValue = options.some(o => o.value === model) ? model : source.currentValue;
  const configOptions = [{ ...source, options, currentValue }];
  const meta = options.find(o => o.value === currentValue)?._meta?.kiro;
  const levels = currentValue !== 'auto' && meta?.hasEffort && Array.isArray(meta.effortLevels) ? meta.effortLevels.filter(v => typeof v === 'string') : [];
  if (levels.length) configOptions.push({ id: 'effortLevel', name: '思考强度', category: 'thought_level', type: 'select', currentValue: levels.includes(effort) ? effort : levels.includes(meta.defaultEffortLevel) ? meta.defaultEffortLevel : levels[0], options: levels.map(value => ({ value, name: value, isDefault: value === meta.defaultEffortLevel })) });
  return { ...catalog, configOptions };
}
