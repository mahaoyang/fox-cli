// Fallback only. Native session limits always override this table, including custom windows.
// Checked 2026-10-29. Codex 0.165.0 model catalog: effective_context_window_percent=95.
// CLI limits differ from API model maxima; never substitute an API's 1M window here.
// Kiro: https://kiro.dev/docs/models/available-models/
const MODEL_WINDOWS = Object.freeze({
  // DeepSeek API model catalog, checked 2026-11-08:
  // https://api-docs.deepseek.com/api/list-models/
  deepseek: Object.freeze({ 'deepseek-flash': 1048576, 'deepseek-v4-pro': 1048576 }),
  codex: Object.freeze({
    'gpt-6.1-sol': 475000, 'gpt-6.1-terra': 475000,
    'gpt-6-astra': 258400, 'gpt-6-sol': 258400, 'gpt-6-luna': 258400,
    'gpt-5.6-sol': 258400, 'gpt-5.6-terra': 258400, 'gpt-5.6-luna': 258400,
  }),
  kiro: Object.freeze({
    'gpt-5.6-sol': 1000000, 'gpt-5.6-terra': 1000000, 'gpt-5.6-luna': 1000000,
    'claude-fable-5.1': 1000000, 'claude-opus-5.5': 1000000, 'claude-opus-5': 1000000,
    'claude-opus-4.8': 1000000, 'claude-sonnet-5.5': 1000000,
  }),
});
export function modelWindow(provider, model) {
  const id = String(model || '').toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '');
  // Auto routers and unverified models have no invented universal default.
  return MODEL_WINDOWS[provider]?.[id] ?? null;
}
