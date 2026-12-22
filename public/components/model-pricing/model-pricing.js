import { claudeModelPrice, claudePriceKey } from './claude-pricing.js';
import { api } from '../../modules/api.js';
import { codexModelRate, codexModelPrice, antigravityModelRate, antigravityModelPrice, formatDollarPrice, refreshMissingCodexPrices } from './prices.js';
export function createPricing(readUsage = () => null) {
  return {
    hasPrices: item => ['codex', 'antigravity', 'ccr', 'claude'].includes(item?.provider),
    hasReferenceQuota: item => item?.provider === 'ccr',
    hasRate: item => item?.provider !== 'deepseek',
    formatPrice(item, value, model) {
      if (item?.provider === 'ccr') return Number.isFinite(value) ? String(value) : '—';
      const price = formatDollarPrice(value);
      return item?.provider === 'claude' && Number.isFinite(value) && claudePriceKey(model) === 'haiku-5-5' ? `${price} 起` : price;
    },
    async refresh(item, choices) {
      if (item?.provider !== 'codex') return false;
      return refreshMissingCodexPrices(choices, missing => {
        const query = new URLSearchParams(missing.map(model => ['model', model.value.toLowerCase()]));
        return api(`/api/codex-prices?${query}`, 'GET', undefined, { retry: false });
      });
    },
    modelRate,
    modelPrice,
  };

  function modelPrice(item, model) {
    if (!model?.value) return null;
    if (item?.provider === 'claude') return claudeModelPrice(model);
    if (item?.provider === 'antigravity') return antigravityModelPrice(model);
    return item?.provider === 'ccr'
      ? readUsage(item.id)?.model_reference_prices?.[model.value] || claudeModelPrice(model) || codexModelPrice(model)
      : codexModelPrice(model);
  }
  function modelRate(item, model, choices) {
    if (item?.provider === 'antigravity') return antigravityModelRate(model, choices);
    if (item?.provider === 'codex') return codexModelRate(model, choices);
    if (item?.provider === 'ccr') return codexModelRate(model, choices, model => modelPrice(item, model));
    // Relative to the most expensive listed model (1×), from the maintained Claude price table.
    if (item?.provider === 'claude') return codexModelRate(model, choices, claudeModelPrice);
    if (item?.provider === 'deepseek') return '';
    const rate = model?._meta?.kiro?.rateMultiplier;
    return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? `${rate}×` : '倍率未知';
  }
}
