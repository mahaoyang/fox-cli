import { contextSnapshot } from './common.js';
export function kiroContext(meta, model) {
  if (meta.contextUsageInvalidated === true || meta.usagePercentage === null || meta.contextUsage?.usagePercentage === null) return null;
  const context = meta.contextUsage || {};
  const contextWindow = (meta.breakdown || meta.contextBreakdown)?.window || {};
  return contextSnapshot({ used: context.used, size: contextWindow.sizeTokens ?? context.size, percentage: meta.usagePercentage ?? context.usagePercentage ?? contextWindow.usagePercentage, source: 'kiro', provider: 'kiro', model });
}
