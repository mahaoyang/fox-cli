import { reconcileProfiles } from '../../modules/profile-state.js';
import { usageFor } from '../../modules/profile-quota.js';
import { exhausted, family, usable } from '../../modules/account-pool.js';
import { api } from '../../modules/api.js';
import { loadFormDefaults } from '../../modules/preferences.js';

// Loading the account list from the server, restoring the last open session and warming CLI processes in the background.
export function createStartup({ acceptInit, activityFor, connectEvents, ensureConnected, loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected, state, syncFocusEvents }) {
  async function refresh() {
    const data = await api('/api/state'); state.defaultImportPath = data.defaultImportPath; state.machineId = data.machineId; state.instances = reconcileProfiles(state.instances, data.instances);
    for (const item of state.instances) for (const sid of item.activeSessionIds || []) Object.assign(activityFor(`${item.id}:${sid}`), { busy: true, replyPending: true });
    loadFormDefaults(data.formDefaults || {});
    resources.hydrate();
    const saved = restoreActiveTab();
    if (!state.selected) {
      const preferred = saved?.instanceId && state.instances.some(x => x.id === saved.instanceId) ? state.instances.find(x => x.id === saved.instanceId) : null;
      state.selected = preferred?.id || state.instances[0]?.id || null;
      if (preferred && saved?.sessionId && preferred.conversations?.some(c => c.sessionId === saved.sessionId)) preferred.sessionId = saved.sessionId;
    }
    if (state.selected && !state.instances.some(x => x.id === state.selected)) state.selected = state.instances[0]?.id || null;
    if (state.focus && !state.instances.some(x => x.id === state.focus)) { state.focus = null; syncFocusEvents(); }
    rememberActiveTab(); render();
    if (state.selected && !state.source) { connectEvents(selected()); await loadSession(selected().sessionId); }
    void warmProcesses();
  }
  // Start-up warm-up: the current session's account first, then one account per other CLI, one at a time.
  // Each start also reconnects that account's current session, so its thread is ready before the user switches.
  let warmed = false;
  async function warmProcesses() {
    if (warmed) return; warmed = true;
    const first = selected();
    if (first && first.status !== 'running') await ensureConnected(first);
    const covered = new Set(first ? [family(first)] : []);
    for (const item of state.instances) if (item.status === 'running') covered.add(family(item));
    for (const item of state.instances) {
      const kind = family(item);
      if (covered.has(kind) || !usable(item) || exhausted(item, usageFor(item.id))) continue;
      try {
        const data = await api(`/api/instances/${item.id}/start`, 'POST', { sessionId: item.sessionId || undefined });
        item.status = 'running'; covered.add(kind);
        if (state.selected === item.id && data.init) acceptInit(data.init);
        renderAccount();
      } catch { /* not logged in or proxy down: try the next account of this CLI */ }
    }
    renderList();
  }
  return { refresh };
}
