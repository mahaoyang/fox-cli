import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';

// The compact picker shows a few models; the rest expand in place.
// Nothing here is a hand-kept list: order and selection come from the catalog itself
// (newest version first, newest of each family first) plus what this browser actually used.
export const FEATURED_LIMIT = 5;
const RECENT_LIMIT = 3;

// "claude-opus-5-5-20260301" -> { family: 'opus', score: 505 }; models without a version score -1.
export function modelRelease(model) {
  const id = String(model?.value ?? '').toLowerCase()
    .replace(/^claude-/, '').replace(/[-_@]?(?:20\d{2}-?\d{2}-?\d{2}|\d{8})\b/g, '');
  const match = /(?:^|[-_/. ])v?(\d{1,2})(?:[-.](\d{1,2}))?(?![\d])/.exec(id);
  const family = (match ? id.slice(0, match.index) + id.slice(match.index + match[0].length) : id).replace(/[-_. ]+/g, '-').replace(/^-|-$/g, '');
  return { family, score: match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : -1 };
}

// Unversioned entries (auto, default…) keep the catalog's order at the top; versioned ones follow newest first.
export function sortByRelease(models) {
  return models.map((model, index) => ({ model, index, ...modelRelease(model) }))
    .sort((a, b) => (a.score < 0) !== (b.score < 0) ? (a.score < 0 ? -1 : 1) : b.score - a.score || a.index - b.index)
    .map(entry => entry.model);
}

// Selected, CLI default and recently used models stay visible; then the newest of each family; then the newest left.
export function featuredModels(models, currentValue, { recent = [], limit = FEATURED_LIMIT } = {}) {
  const ordered = sortByRelease(models);
  if (ordered.length <= limit) return ordered;
  const picked = new Set();
  const pin = model => { if (model && picked.size < limit) picked.add(model); };
  pin(ordered.find(model => model.value === currentValue));
  pin(ordered.find(model => model.isDefault === true));
  pin(ordered.find(model => modelRelease(model).score >= 0));
  for (const value of recent.slice(0, RECENT_LIMIT)) pin(ordered.find(model => model.value === value));
  const seen = new Set();
  for (const model of ordered) {
    const { family } = modelRelease(model);
    if (!seen.has(family)) { seen.add(family); pin(model); }
  }
  for (const model of ordered) pin(model);
  return ordered.filter(model => picked.has(model));
}

const recentKey = provider => `model-recent:${provider}`;
export function recentModels(provider) {
  try { const list = JSON.parse(browserPreference(recentKey(provider), '[]')); return Array.isArray(list) ? list.filter(value => typeof value === 'string') : []; }
  catch { return []; }
}
export function rememberRecentModel(provider, value) {
  if (!provider || !value) return;
  rememberBrowserPreference(recentKey(provider), JSON.stringify([value, ...recentModels(provider).filter(old => old !== value)].slice(0, 8)));
}
