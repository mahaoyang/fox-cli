import { beginConnection } from '../../modules/connection-state.js';
import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

// Opening a session: restores its history and work state, connects the CLI, and keeps overlapping loads from racing each other.
export function createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions, connectEvents, conversationScope, drainQueue, ensureConnected, historyScope, persistChatWork, refreshCredits, refreshContext, refreshProfileModels, rememberActiveTab, render, renderCreditPlaceholder, renderMessages, renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading, closeSlashSearch, state, syncFocusEvents }) {
  const sessionLoads = new Map();
  function hasSessionLoad(profileId) { return [...sessionLoads.keys()].some(key => key.startsWith(`${profileId}:`)); }
  function loadSession(sessionId, { connect = true } = {}) {
    const profileId = state.selected;
    const finishConnection = connect ? beginConnection(profileId) : () => {};
    if (connect) setStatus(selected()?.status);
    const key = `${profileId}:${sessionId}`;
    // Re-selecting an in-flight session must activate it again (A → B → A).
    const task = restoreSession(sessionId, connect).catch(error => {
      if (state.selected === profileId && selected()?.sessionId === sessionId) {
        $('#connection-error').textContent = error.message;
        $('#connection-error').classList.remove('hidden');
      }
      error.feedbackHandled = true;
      throw error;
    }).finally(() => {
      if (sessionLoads.get(key) === task) sessionLoads.delete(key);
      finishConnection();
      if (state.selected === profileId) render();
    });
    sessionLoads.set(key, task);
    return task;
  }
  async function restoreSession(sessionId, connect) {
    persistChatWork();
    conversationScope.invalidate();
    if (!sessionId) {
      state.messages = []; renderMessages();
      if (connect) await ensureConnected(selected());
      return;
    }
    const item = selected(), profileId = item.id;
    const saved = item.conversations?.find(c => c.sessionId === sessionId);
    item.sessionId = sessionId;
    const isCurrent = conversationScope.capture();

    state.messages = [];
    setConfigOptions(saved?.session?.configOptions || []);
    setContextUsage(null);
    renderSessions(); renderMessages(); rememberActiveTab();
    const finishHistoryLoading = showHistoryLoading();
    try {
    const entry = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: false });
    if (!isCurrent()) return;
    resources.accept(`${profileId}:${sessionId}`, entry.workState || {});
    selected().sessionId = sessionId; rememberActiveTab(); state.messages = []; if (entry.init) acceptInit(entry.init); acceptSession(entry.session);
    void refreshProfileModels(selected());
    replayHistory(entry.events);
    renderSessions(); renderMessages(); finishHistoryLoading();
    if (!connect) return;
    if (!await ensureConnected(item) || !isCurrent()) return;
    const connected = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: true });
    if (!isCurrent()) return;
    if (connected.init) acceptInit(connected.init);
    state.messages = []; acceptSession(connected.session); replayHistory(connected.events); renderMessages();
    await applyPendingModelOptions();
    // Restoring resets usage to null and replayed history carries no usage packet, so ask the live CLI for it.
    if (isCurrent() && state.contextUsage == null) void refreshContext();
    if (!state.busy) void drainQueue();
    } finally { finishHistoryLoading(); }
  }
  function selectInstance(id) {
    conversationScope.invalidate();
    historyScope.invalidate();
    $('#connection-error').classList.add('hidden');
    persistChatWork();
    const previousId = state.selected;
    if (state.source) state.source.close();
    if (previousId && previousId !== id) void api('/api/release', 'POST', { id: previousId }).catch(() => {});
    state.selected = id; state.messages = []; state.commands = []; state.modes = []; state.advertisedCommands = []; closeSlashSearch(); state.initialized = null; setConfigOptions([]); setContextUsage(null);
    renderCreditPlaceholder(); renderUsage();
    rememberActiveTab(); if (!state.focus) { resetLogin(); restoreLogin(); } if (state.focus === id) state.focus = null; syncFocusEvents(); const item = selected(); if (item) { connectEvents(item); refreshCredits(); loadSession(item.sessionId).catch(e => toast(e)); } render();
  }
  return { sessionLoads, hasSessionLoad, loadSession, selectInstance };
}
