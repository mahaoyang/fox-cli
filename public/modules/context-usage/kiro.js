import { contextSnapshot } from './common.js';
export function kiroContext(meta, model) {
  if (meta.contextUsageInvalidated === true || meta.usagePercentage === null || meta.contextUsage?.usagePercentage === null) return null;
  const context = meta.contextUsage || {};
  const window = (meta.breakdown || meta.contextBreakdown)?.window || {};
  return contextSnapshot({ used: context.used, size: window.sizeTokens ?? context.size, percentage: meta.usagePercentage ?? context.usagePercentage ?? window.usagePercentage, source: 'kiro', provider: 'kiro', model });
}
