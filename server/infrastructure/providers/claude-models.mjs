import { speedOptions } from '../../../shared/policies/speed.js';

// Effort starts at Haiku 5.5, Sonnet 4.6, and Opus 4.5.
function effortChoices(model) {
  const version = /^claude-(haiku|sonnet|opus)-(\d+)(?:-(\d+))?(?:-|$)/.exec(model);
  if (!version) return [];
  const [, tier, major, minor = '0'] = version;
  const [minMajor, minMinor] = { haiku: [5, 5], sonnet: [4, 6], opus: [4, 5] }[tier];
  return +major > minMajor || (+major === minMajor && +minor >= minMinor)
    ? ['auto', 'low', 'medium', 'high'] : [];
}

const effortLabels = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };

export function claudeModelOptions(model, effort, advertised) {
  const choices = advertised ?? effortChoices(model);
  return choices.length ? [{
    id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select',
    currentValue: choices.includes(effort) ? effort : 'auto',
    options: choices.map(value => ({ value, name: effortLabels[value] || value })),
  }] : [];
}

function modelName(model) {
  const label = model.displayName || model.value;
  if (typeof model.resolvedModel !== 'string' || !model.resolvedModel) return label;
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?:-|$))?/i.exec(model.resolvedModel) || [];
  const version = major && [major, minor].filter(Boolean).join('.');
  const resolved = family ? `${family[0].toUpperCase()}${family.slice(1)} ${version}` : model.resolvedModel;
  if (model.value === 'default') return `Claude Code 默认 · ${resolved}`;
  if (version && !/\d+(?:[.-]\d+)?/.test(label)) return resolved;
  return label;
}

// `fixedModel` clients choose their model elsewhere (CCR); the others offer Claude Code's own menu.
export function createClaudeModels({ discover, fixedModel }) {
  let models = [
    { value: 'default', name: 'Claude Code 默认模型' },
    { value: 'sonnet', name: 'Claude Sonnet' },
    { value: 'opus', name: 'Claude Opus' },
    { value: 'haiku', name: 'Claude Haiku' },
  ];
  let catalog, nextCatalogCheck = 0;
  function discoverModels() {
    if (Date.now() < nextCatalogCheck) return;
    catalog ||= discover().then(data => {
      if (!Array.isArray(data?.models)) throw new Error('Claude Code 未提供模型列表');
      const choices = data.models.filter(model => typeof model?.value === 'string' && model.value).map(model => ({
        value: model.value,
        name: modelName(model),
        resolvedModel: model.resolvedModel,
        overflow: model.overflow === true,
        isDefault: model.value === 'default',
        fast: model.supportsFastMode === true,
        efforts: model.supportsEffort
          ? ['auto', ...(Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : []).filter(value => value !== 'auto' && Object.hasOwn(effortLabels, value))]
          : [],
      }));
      if (!choices.length) throw new Error('Claude Code 未提供模型列表');
      models = choices;
    }).catch(() => {
      // Keep the last usable list if Claude Code is temporarily unavailable.
    }).finally(() => {
      catalog = undefined;
      nextCatalogCheck = Date.now() + 60000;
    });
    return catalog;
  }
  function choicesFor(model) {
    return !fixedModel ? models.find(option => option.value === model)?.efforts ?? [] : effortChoices(model);
  }
  const supportsFast = model => !fixedModel && models.find(option => option.value === model)?.fast === true;
  function configOptions(model, effort, speed) {
    const options = claudeModelOptions(model, effort, choicesFor(model));
    if (!fixedModel) options.unshift({ id: 'model', name: '模型', type: 'select', currentValue: model, options: models });
    if (supportsFast(model)) options.push(...speedOptions([{ id: 'fast', description: '响应更快；订阅账号从额外用量扣费' }], speed));
    return options;
  }

  return {
    configOptions, choicesFor, supportsFast, discoverModels,
    has: value => models.some(option => option.value === value),
    first: () => models[0].value,
  };
}
