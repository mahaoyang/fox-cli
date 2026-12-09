import { contextSnapshot, count } from '../common.js';
import { requestUsage } from '../request-usage.js';
import { modelWindow } from './model-windows.js';
// Occupancy is that of the latest assistant message; a result's token totals add
// up every request in the turn.
export function claudeRequestUsage(usage) {
  return requestUsage({
    uncachedInput: usage?.input_tokens,
    cacheRead: usage?.cache_read_input_tokens,
    cacheWrite: usage?.cache_creation_input_tokens,
    output: usage?.output_tokens,
    reasoning: usage?.output_tokens_details?.thinking_tokens,
  });
}

export function claudeContext({ usage, model }, { size, selected, turnUsage }) {
  const used = usage.input_tokens + usage.output_tokens +
    (count(usage.cache_creation_input_tokens) ?? 0) + (count(usage.cache_read_input_tokens) ?? 0);
  const shown = selected === 'default' ? model : selected;
  const snapshot = contextSnapshot({ used, size, fallbackSize: modelWindow('claude', shown), source: 'claude', model: shown });
  return { ...snapshot, requestUsage: claudeRequestUsage(usage), ...(turnUsage && { turnUsage }) };
}
