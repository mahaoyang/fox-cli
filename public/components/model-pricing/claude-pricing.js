// Standard Claude API prices, USD per million input, output and cache-hit tokens.
// https://platform.claude.com/docs/en/about-claude/pricing
const prices = {
  'mythos-5-2': [8, 40, 0.2],
  'mythos-5-1': [10, 50, 0.25],
  'mythos-5': [10, 50, 1],
  'fable-5-2': [8, 40, 0.2],
  'fable-5-1': [10, 50, 0.25],
  'fable-5': [10, 50, 1],
  'opus-5-6': [4, 20, 0.2],
  'opus-5-5': [4, 20, 0.2],
  'opus-5': [5, 25, 0.5],
  'opus-4-8': [5, 25, 0.5],
  'opus-4-7': [5, 25, 0.5],
  'opus-4-6': [5, 25, 0.5],
  'opus-4-5': [5, 25, 0.5],
  'opus-4-1': [15, 75, 1.5],
  'opus-4': [15, 75, 1.5],
  'sonnet-5-6': [2, 10, 0.1],
  'sonnet-5-5': [2, 10, 0.1],
  'sonnet-5': [2, 10, 0.2],
  'sonnet-4-6': [3, 15, 0.3],
  'sonnet-4-5': [3, 15, 0.3],
  'sonnet-4': [3, 15, 0.3],
  'haiku-5-5': [0.1, 0.5, 0.01],
  'haiku-4-5': [1, 5, 0.1],
  'haiku-3-5': [0.8, 4, 0.08],
};

export function claudePriceKey(model) {
  return String(model?.resolvedModel || model?.value || '').toLowerCase().replace(/^claude-/, '').replace(/-\d{4}-?\d{2}-?\d{2}$/, '').replaceAll('.', '-');
}

export function claudeModelPrice(model) {
  const key = claudePriceKey(model);
  return Object.hasOwn(prices, key) ? prices[key] : null;
}
