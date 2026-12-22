import { providerFor } from './providers.js';

const NAME_LIMIT = 48;
// Each CLI is its own namespace: the icon beside a name already tells the CLIs apart.
function takenNames(provider, profiles, excludeId) {
  const cli = providerFor({ provider }).id;
  return new Set(Array.from(profiles)
    .filter(item => !item.archived && item.id !== excludeId && providerFor(item).id === cli)
    .map(item => item.name.toLowerCase()));
}
// "CC" → "CC1" → "CC2", with "L" marking a local-mode account ("CCL"); a base already ending in a digit gets a space so the number stays readable.
function numberedName(base, names) {
  const gap = /\d$/.test(base) ? ' ' : '';
  let name = base;
  for (let index = 1; names.has(name.toLowerCase()); index++) {
    const suffix = `${gap}${index}`;
    name = base.slice(0, NAME_LIMIT - suffix.length) + suffix;
  }
  return name;
}

export function uniqueProfileName(value, provider, profiles, excludeId) {
  const base = String(value || '').trim().slice(0, NAME_LIMIT) || providerFor({ provider }).short;
  return numberedName(base, takenNames(provider, profiles, excludeId));
}

export function defaultProfileName(provider, profiles, systemMode = false) {
  const { short } = providerFor({ provider });
  return numberedName(systemMode ? `${short}L` : short, takenNames(provider, profiles));
}
