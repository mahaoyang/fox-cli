import { reconcileProfiles } from '../../modules/profile-state.js';
import { exhausted, family, usable } from '../../modules/account-pool.js';
import { api } from '../../modules/api.js';
import { toast } from '../../modules/ui.js';
import { loadFormDefaults } from '../../modules/preferences.js';

// Loading the account list from the server, restoring the last open session and warming CLI processes in the background.
export function createStartup({ tabLayout, request = api, notifyError = toast, reportWarmupFailure = (id, error) => console.warn('CLI 预热失败', id, error), readAccountUsage = () => undefined, acceptInit, activityFor, conversationScope, loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected, state, syncFocusEvents }) {
  let refreshRevision = 0;
  async function refresh({ firstState, onHistoryReady } = {}) {
    const revision = ++refreshRevision;
    const initial = firstState ? await firstState : { data: await request('/api/state') };
    if (revision !== refreshRevision) return;
    if (initial.error) throw new Error(initial.error.message, { cause: initial.error });
    const { data } = initial;
    state.defaultImportPath = data.defaultImportPath; state.machineId = data.machineId; state.instances = reconcileProfiles(state.instances, data.instances);
    for (const item of state.instances) for (const sid of item.activeSessionIds || []) Object.assign(activityFor(`${item.id}:${sid}`), { busy: true, replyPending: true });
    loadFormDefaults(data.formDefaults || {});
    resources.hydrate();
    const saved = restoreActiveTab();
    if (!state.selected) {
      const preferred = saved?.instanceId && state.instances.some(x => x.id === saved.instanceId) ? state.instances.find(x => x.id === saved.instanceId) : null;
      state.selected = preferred?.id || state.instances[0]?.id || null;
      if (preferred && saved?.sessionId && preferred.conversations?.some(c => c.sessionId === saved.sessionId)) preferred.sessionId = saved.sessionId;
      const profile = selected();
      const session = profile?.conversations?.find(row => row.sessionId === profile.sessionId);
      if (session?.handoffBackground) {
        let foreground;
        for (const item of state.instances) {
          if (item.archived) continue;
          const row = item.conversations?.find(row => row.handoffGroup === session.handoffGroup && row.handoffBackground === false);
          if (row) { foreground = { item, row }; break; }
        }
        if (foreground) {
          state.selected = foreground.item.id;
          foreground.item.sessionId = foreground.row.sessionId;
        } else {
          profile.sessionId = profile.conversations.find(row => !row.handoffBackground)?.sessionId || null;
        }
      }
    }
    if (state.selected && !state.instances.some(x => x.id === state.selected)) state.selected = state.instances[0]?.id || null;
    tabLayout?.initialize();
    if (state.focus && !state.instances.some(x => x.id === state.focus)) { state.focus = null; syncFocusEvents(); }
    function historyReady() {
      const notify = onHistoryReady;
      onHistoryReady = undefined;
      notify?.();
      scheduleWarmup(500);
    }
    if (state.selected && !state.source) {
      const loading = loadSession(selected().sessionId, { onHistoryReady: historyReady });
      const current = conversationScope.capture();
      void loading.catch(error => { if (current()) notifyError(error); }).finally(historyReady);
    } else {
      historyReady();
    }
    rememberActiveTab(); render();
    // Other providers still warm up if the active history request stalls.
    scheduleWarmup(2500);
  }
  let warmupTimer;
  function scheduleWarmup(delay) {
    if (warmed) return;
    clearTimeout(warmupTimer);
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      void warmProcesses().catch(error => notifyError(error));
    }, delay);
  }
  // Warm other providers serially (concurrency 1) after the active session is ready; Kiro connects on demand.
  let warmed = false;
  async function warmProcesses() {
    if (warmed) return; warmed = true;
    const first = selected();
    const groups = new Map();
    for (const item of [first, ...state.instances].filter(Boolean)) {
      const kind = family(item);
      if (kind === 'kiro' || item === first) continue;
      if (!groups.has(kind)) groups.set(kind, []);
      if (!groups.get(kind).includes(item)) groups.get(kind).push(item);
    }
    for (const items of groups.values()) {
      if (items.some(item => item.status === 'running') || (first?.status === 'running' && family(first) === family(items[0]))) continue;
      for (const item of items) {
        if (!usable(item) || exhausted(item, readAccountUsage(item.id))) continue;
        try {
          const current = conversationScope.capture();
          const data = await request(`/api/instances/${item.id}/start`, 'POST', { accountOnly: true });
          item.status = 'running';
          if (current() && state.selected === item.id && data.init) acceptInit(data.init);
          renderAccount();
          break;
        } catch (error) { reportWarmupFailure(item.id, error); }
      }
    }
    renderList();
  }
  return { refresh };
}
