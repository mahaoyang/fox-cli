import { reconcileProfiles } from '../../modules/profile-state.js';
import { usageFor } from '../../modules/profile-quota.js';
import { exhausted, family, usable } from '../../modules/account-pool.js';
import { api } from '../../modules/api.js';
import { toast } from '../../modules/ui.js';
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
    // Staged startup (P0 -> P1 -> P3):
    // P0 renders the active session history first without competing with SSE or background warmups;
    // P1 opens the active account's SSE stream and connects its CLI once history is painted;
    // P3 warms other providers serially after the active session is interactive.
    const scheduleWarmup = () => {
      if (warmed) return;
      setTimeout(() => { void warmProcesses().catch(error => toast(error)); }, 800);
    };
    if (state.selected && !state.source) {
      const targetId = state.selected;
      const target = selected();
      void loadSession(target.sessionId, {
        onHistoryReady: () => {
          if (state.selected === targetId && !state.source) connectEvents(selected());
        },
      }).catch(error => toast(error)).finally(scheduleWarmup);
    } else {
      scheduleWarmup();
    }
  }
  // Warm other providers serially (concurrency 1) after the active session is ready; Kiro connects on demand.
  let warmed = false;
  async function warmProcesses() {
    if (warmed) return; warmed = true;
    const first = selected();
    const groups = new Map();
    for (const item of [first, ...state.instances].filter(Boolean)) {
      const kind = family(item);
      if (kind === 'kiro') continue;
      if (!groups.has(kind)) groups.set(kind, []);
      if (!groups.get(kind).includes(item)) groups.get(kind).push(item);
    }
    for (const items of groups.values()) {
      if (items.some(item => item.status === 'running')) continue;
      for (const item of items) {
        if (item !== first && (!usable(item) || exhausted(item, usageFor(item.id)))) continue;
        try {
          if (item === first) {
            if (!await ensureConnected(item)) continue;
          } else {
            const data = await api(`/api/instances/${item.id}/start`, 'POST', { sessionId: item.sessionId || undefined });
            item.status = 'running';
            if (state.selected === item.id && data.init) acceptInit(data.init);
          }
          renderAccount();
          break;
        } catch { /* Try the next account without affecting another provider. */ }
      }
    }
    renderList();
  }
  return { refresh };
}
