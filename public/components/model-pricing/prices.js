import { claudeModelPrice } from './claude-pricing.js';

// Standard speed, short-context USD / 1M tokens: [input, output, cached input].
// Source: https://developers.openai.com/api/docs/pricing and model detail pages.
// Checked 2026-10-27. Update this table when validating CLI upgrades.
const CODEX_PRICES = Object.freeze({
  'gpt-6-astra': [10, 50, 1],
  'gpt-6.1-sol': [2, 10, .1],
  'gpt-6.1-terra': [1, 5, .05],
  'gpt-6-sol': [2, 10, .2],
  'gpt-6-luna': [.1, .5, .01],
  'gpt-5.6-sol': [4, 20, .4],
  'gpt-5.6-terra': [2, 12, .2],
  'gpt-5.6-luna': [.2, 1.2, .02],
  'gpt-5.6-cyber': [12.5, 75, 1.25],
  'gpt-rosalind-research': [5, 25, .5],
  'gpt-rosalind-discovery': [5, 25, .5],
});
// Antigravity standard speed, short-context USD / 1M tokens: [input, output, cached input].
// Sources: Google Gemini API pricing and Anthropic Claude API pricing.
// Checked 2026-12-22. Update this table when validating Antigravity CLI upgrades.
// Orchestrator modes have no standalone API price and intentionally resolve to '价格未知'.
const ANTIGRAVITY_PRICES = Object.freeze({
  'gemini-4-carbon': [4, 20, .2],
  'gemini-4-neon': [3, 15, .15],
  'gemini-helium': [1.5, 7.5, .075],
  'gemini-4-hydrogen': [1.5, 7.5, .075],
});
const cacheKey = 'fox-cli.codex-prices.v1';
const retryDelay = 60 * 60 * 1000;
let prices = Object.create(null);
let lastAttempt = 0;
let pending;

function mergePrices(rows) {
  for (const [key, row] of Object.entries(rows || {})) {
    if (/^[a-z0-9][a-z0-9.-]*$/.test(key) && Array.isArray(row) && row.length === 3
      && row.every((value, index) => (index === 2 && value === null) || (Number.isFinite(value) && value >= 0))) {
      prices[key] = row;
    }
  }
}

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    mergePrices(saved?.prices);
    if (Number.isFinite(saved?.lastAttempt)) lastAttempt = Math.max(lastAttempt, saved.lastAttempt);
  } catch {}
}

function saveCache() {
  try { localStorage.setItem(cacheKey, JSON.stringify({ prices, lastAttempt })); } catch {}
}

readCache();

export async function refreshMissingCodexPrices(models, loadPrices) {
  readCache();
  const missing = models.filter(model => model?.value && !codexModelPrice(model));
  if (!missing.length) return false;
  if (pending) return pending;
  const now = Date.now();
  if (now >= lastAttempt && now - lastAttempt < retryDelay) return false;
  lastAttempt = now;
  saveCache();
  pending = Promise.resolve().then(() => loadPrices(missing)).then(rows => {
    mergePrices(rows);
    saveCache();
    return true;
  }).catch(() => false).finally(() => { pending = undefined; });
  return pending;
}

export function codexModelPrice(model) {
  const id = String(model?.value || '').toLowerCase();
  const key = id.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return prices[id] || prices[key] || (Object.hasOwn(CODEX_PRICES, key) ? CODEX_PRICES[key] : null);
}
function normalizeAntigravityKey(raw) {
  return String(raw || '').trim().toLowerCase()
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
    .replace(/[._\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
export function antigravityModelPrice(model) {
  for (const candidate of [model?.resolvedModel, model?.value, model?.name]) {
    const key = normalizeAntigravityKey(candidate);
    const claude = claudeModelPrice({ value: key });
    if (claude) return claude;
    if (key && Object.hasOwn(ANTIGRAVITY_PRICES, key)) return ANTIGRAVITY_PRICES[key];
  }
  return null;
}
export function antigravityModelRate(model, choices) {
  return codexModelRate(model, choices, antigravityModelPrice);
}
export function formatDollarPrice(value) {
  return Number.isFinite(value) && value >= 0 ? `$${value}` : '—';
}
export function formatRelativePrice(ratio) {
  if (!Number.isFinite(ratio) || ratio <= 0) return '价格未知';
  if (ratio < .001) return '<0.001×';
  const digits = ratio >= .1 ? 1 : ratio >= .01 ? 2 : 3;
  const value = String(Number(ratio.toFixed(digits)));
  return `${value}×`;
}
function price(model, lookup) {
  const row = lookup(model);
  return row ? row[0] + row[1] : null;
}
export function codexModelRate(model, choices, lookup = codexModelPrice) {
  const cost = price(model, lookup);
  const baseline = Math.max(0, ...choices.map(choice => price(choice, lookup)).filter(Number.isFinite));
  return cost && baseline ? formatRelativePrice(cost / baseline) : '价格未知';
}
