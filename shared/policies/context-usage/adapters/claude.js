import { contextSnapshot, count } from '../common.js';
import { modelWindow } from './model-windows.js';
// Occupancy is that of the latest assistant message; a result's token totals add
// up every request in the turn.
export function claudeContext({ usage, model }, { size, selected }) {
  const used = usage.input_tokens + usage.output_tokens +
    (count(usage.cache_creation_input_tokens) ?? 0) + (count(usage.cache_read_input_tokens) ?? 0);
  const shown = selected === 'default' ? model : selected;
  return contextSnapshot({ used, size, fallbackSize: modelWindow('claude', shown), source: 'claude', model: shown });
}
