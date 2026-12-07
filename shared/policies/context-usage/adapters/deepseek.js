import { contextSnapshot } from '../common.js';
import { modelWindow } from './model-windows.js';
export function deepseekContext(usage, model) {
  if (!usage) return null;
  const context = contextSnapshot({ used: usage.total_tokens, fallbackSize: modelWindow('deepseek', model), source: 'deepseek', model });
  // The API reports no window, so the table is the normal case and gets no ≈ mark.
  return context && { ...context, hideEstimateMark: true, notes: ['来源：DeepSeek API 最近一次请求用量（含输出），上下文占比为估算'] };
}
