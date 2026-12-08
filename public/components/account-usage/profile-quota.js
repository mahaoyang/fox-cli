const STORE_KEY = 'fox-profile-usage';
const usageByProfile = new Map();
// Keep the last snapshot (with the CLI's reset times) across restarts so exhaustion state survives.
try { for (const [id, usage] of Object.entries(JSON.parse(localStorage.getItem(STORE_KEY) || '{}'))) if (usage && typeof usage === 'object') usageByProfile.set(id, usage); } catch {}
function persistUsage() { try { localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(usageByProfile))); } catch {} }

export function usageFor(id) { return usageByProfile.get(id); }

export function storeProfileUsage(profile, usage) {
  usageByProfile.set(profile.id, usage);
  persistUsage();
}
