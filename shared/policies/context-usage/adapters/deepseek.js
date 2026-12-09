import { contextSnapshot } from '../common.js';
import { requestUsage } from '../request-usage.js';
import { modelWindow } from './model-windows.js';
export function deepseekRequestUsage(usage) {
  return requestUsage({
    uncachedInput: usage?.prompt_cache_miss_tokens,
    cacheRead: usage?.prompt_cache_hit_tokens,
    output: usage?.completion_tokens,
    reasoning: usage?.completion_tokens_details?.reasoning_tokens,
  });
}

export function deepseekContext(usage, model, turnUsage) {
  if (!usage) return null;
  const context = contextSnapshot({ used: usage.total_tokens, fallbackSize: modelWindow('deepseek', model), source: 'deepseek', model });
  // The API reports no window, so the table is the normal case and gets no ≈ mark.
  return context && { ...context, hideEstimateMark: true, requestUsage: deepseekRequestUsage(usage), ...(turnUsage && { turnUsage }), notes: ['来源：DeepSeek API 最近一次请求用量（含输出），上下文占比为估算'] };
}
