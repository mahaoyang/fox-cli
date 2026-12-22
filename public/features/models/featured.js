import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';

// The compact picker shows a few models; the rest expand in place.
// Apart from UNNUMBERED_RELEASES and isShelved, nothing here is a hand-kept list: order and selection come from the catalog itself
// (routing aliases first, then newest versioned releases across brands/families, then other unversioned modes)
// plus what this browser actually used.
const FEATURED_LIMIT = 5;
const RECENT_LIMIT = 3;
// Current models whose vendor dropped the number from the id; ranked with the generation they ship in.
const UNNUMBERED_RELEASES = { 'gemini-helium': { family: 'gemini-helium', score: 400 } };
const ROUTING_ALIAS = /^(?:auto|default)$/i;

// Antigravity recommends its Gemini models only. Claude and Orchestrator modes are listed last, and only when expanded unless selected.
const isShelved = (model, provider) => provider === 'antigravity' && !isRoutingAlias(model)
  && (modelBrand(model) === 'claude' || modelRelease(model).score < 0);

function isRoutingAlias(model) {
  return ROUTING_ALIAS.test(String(model?.value ?? '').trim());
}

function parseRelease(raw) {
  const id = String(raw ?? '').toLowerCase()
    .replace(/^claude-/, '').replace(/[-_@]?(?:20\d{2}-?\d{2}-?\d{2}|\d{8})\b/g, '');
  const match = /(?:^|[-_/. ])v?(\d{1,2})(?:[-.](\d{1,2}))?(?![\d])/.exec(id);
  const family = (match ? id.slice(0, match.index) + id.slice(match.index + match[0].length) : id)
    .replace(/[-_. ]+/g, '-').replace(/^-|-$/g, '');
  return { family, score: match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : -1 };
}

// "claude-opus-5-5-20260301" -> { family: 'opus', score: 505 }; models without a version score -1.
export function modelRelease(model) {
  const primary = UNNUMBERED_RELEASES[String(model?.value ?? '').toLowerCase()] || parseRelease(model?.value);
  if (primary.score >= 0 || isRoutingAlias(model)) return primary;
  for (const fallback of [model?.resolvedModel, model?.name]) {
    if (!fallback) continue;
    const parsed = parseRelease(fallback);
    if (parsed.score >= 0) return parsed;
  }
  return primary;
}

function modelBrand(model) {
  const raw = String(model?.resolvedModel || model?.value || '').toLowerCase()
    .replace(/^model[-_.\s]+/, '');
  return raw.split(/[-_./\s]+/).find(Boolean) || '';
}

function releaseTier(entry) {
  if (entry.alias) return 0;
  return entry.score >= 0 ? 1 : 2;
}

// Routing aliases (auto, default) stay at the top; versioned models follow newest first;
// other unversioned entries (e.g. orchestrator/research modes) follow in catalog order.
export function sortByRelease(models, provider) {
  return models.map((model, index) => ({ model, index, alias: isRoutingAlias(model), shelved: isShelved(model, provider), ...modelRelease(model) }))
    .sort((a, b) => a.shelved - b.shelved || releaseTier(a) - releaseTier(b) || b.score - a.score || a.index - b.index)
    .map(entry => entry.model);
}

// Selected, CLI default, routing aliases, newest per brand, and recently used models stay visible;
// then round-robin newest of each versioned family per brand; then the rest in release order.
export function featuredModels(models, currentValue, { recent = [], limit = FEATURED_LIMIT, provider } = {}) {
  const ordered = sortByRelease(models, provider)
    .filter(model => !isShelved(model, provider) || model.value === currentValue || model.isDefault === true);
  if (ordered.length <= limit) return ordered;
  const picked = new Set();
  const pin = model => { if (model && picked.size < limit) picked.add(model); };
  pin(ordered.find(model => model.value === currentValue));
  pin(ordered.find(model => model.isDefault === true));
  for (const model of ordered) if (isRoutingAlias(model)) pin(model);
  const versionedByBrand = new Map();
  for (const model of ordered) {
    const info = modelRelease(model);
    if (info.score < 0 || isRoutingAlias(model)) continue;
    const brand = modelBrand(model);
    if (!versionedByBrand.has(brand)) versionedByBrand.set(brand, []);
    versionedByBrand.get(brand).push({ model, family: info.family });
  }
  for (const entries of versionedByBrand.values()) pin(entries[0].model);
  for (const value of recent.slice(0, RECENT_LIMIT)) pin(ordered.find(model => model.value === value));
  const seenFamilies = new Set();
  const brandQueues = [...versionedByBrand.values()].map(entries => {
    const unique = [];
    for (const entry of entries) {
      if (!seenFamilies.has(entry.family)) {
        seenFamilies.add(entry.family);
        unique.push(entry.model);
      }
    }
    return unique;
  });
  for (let round = 0; picked.size < limit; round++) {
    let added = false;
    for (const queue of brandQueues) {
      if (round < queue.length) { pin(queue[round]); added = true; }
    }
    if (!added) break;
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
