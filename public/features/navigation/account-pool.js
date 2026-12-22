import { providerFor } from '../../../shared/policies/providers.js';
import { accountQuotaExhausted } from '../../../shared/policies/account-quota.js';

// Account pool rules. The pool is the account list order; this module only
// decides ordering and eligibility, callers own persistence and migration.

// cyrb53: small, stable, non-cryptographic hash. Input is the server's machine hash plus the account id.
function machineHash(machineId, id) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (const ch of `${machineId}:${id}`) {
    const code = ch.codePointAt(0);
    h1 = Math.imul(h1 ^ code, 2654435761); h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function hashOrder(machineId, profiles) {
  return [...profiles].sort((a, b) => machineHash(machineId, a.id) - machineHash(machineId, b.id) || a.id.localeCompare(b.id));
}

// Models are only switched inside one family, i.e. one CLI provider.
export function family(profile) { return providerFor(profile).id; }

// Unknown or expired usage leaves the account eligible.
export function exhausted(profile, usage, now = Date.now()) {
  return accountQuotaExhausted(profile.provider, usage, now);
}

// A proxy that is configured but paused forbids direct use, so such an account cannot connect.
export function usable(profile) { return !profile.archived && !(profile.proxyConfigured && profile.proxyEnabled === false); }

// Next account after `current` in list order (wrapping), same family, usable, not exhausted.
export function nextAccount(profiles, current, usageOf) {
  const index = profiles.findIndex(p => p.id === current.id);
  const ordered = index < 0 ? profiles : [...profiles.slice(index + 1), ...profiles.slice(0, index)];
  return ordered.find(p => p.id !== current.id && family(p) === family(current) && usable(p) && !exhausted(p, usageOf(p.id))) || null;
}

export function promote(ids, id) { return ids.includes(id) ? [id, ...ids.filter(x => x !== id)] : ids; }
