import { beginConnection } from '../../modules/connection-state.js';
import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { createSessionMessageCache } from '../../modules/session-message-cache.js';

// Opening a session: restores its history and work state, connects the CLI, and keeps overlapping loads from racing each other.
export function createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions, connectEvents, conversationScope, drainQueue, ensureConnected, historyScope, persistChatWork, refreshCredits, refreshProfileModels, rememberActiveTab, render, renderCreditPlaceholder, renderMessages, renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading, closeSlashSearch, state, syncFocusEvents }) {
  const sessionLoads = new Map();
  const messageCache = createSessionMessageCache({ maxEntries: 8, maxBytes: 12 * 1024 * 1024 });
  const cacheKey = (profileId, sessionId) => `${profileId}:${sessionId}`;
  function saveTranscript(item, sessionId) {
    if (!item || !sessionId || !Array.isArray(state.messages)) return;
    if (sessionLoads.has(cacheKey(item.id, sessionId))) return;
    const saved = item.conversations?.find(row => row.sessionId === sessionId);
    messageCache.set(cacheKey(item.id, sessionId), state.messages, saved?.historyVersion);
  }
  function restoreTranscript(entry, item, sessionId, cached) {
    const saved = item.conversations?.find(row => row.sessionId === sessionId);
    if (saved) saved.historyVersion = entry.historyVersion;
    if (Array.isArray(entry.events)) {
      state.messages = [];
      replayHistory(entry.events);
    } else if (cached) state.messages = cached.messages;
    else state.messages = [];
  }
  function invalidateSession(profileId, sessionId) { messageCache.delete(cacheKey(profileId, sessionId)); }
  function hasSessionLoad(profileId) { return [...sessionLoads.keys()].some(key => key.startsWith(`${profileId}:`)); }
  function loadSession(sessionId, { connect = true, onHistoryReady } = {}) {
    const profileId = state.selected;
    const finishConnection = connect ? beginConnection(profileId) : () => {};
    if (connect) setStatus(selected()?.status);
    const key = `${profileId}:${sessionId}`;
    // Re-selecting an in-flight session must activate it again (A → B → A).
    const restoring = restoreSession(sessionId, connect, onHistoryReady);
    const current = conversationScope.capture();
    const task = restoring.catch(error => {
      if (current() && selected()?.status !== 'stopped') {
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
  async function restoreSession(sessionId, connect, onHistoryReady) {
    persistChatWork();
    conversationScope.invalidate();
    if (!sessionId) {
      state.messages = []; renderMessages();
      onHistoryReady?.();
      if (connect) await ensureConnected(selected());
      return;
    }
    const item = selected(), profileId = item.id;
    const previousSessionId = item.sessionId;
    if (previousSessionId && previousSessionId !== sessionId) saveTranscript(item, previousSessionId);
    const saved = item.conversations?.find(c => c.sessionId === sessionId);
    const key = cacheKey(profileId, sessionId), cached = messageCache.take(key);
    item.sessionId = sessionId;
    const isCurrent = conversationScope.capture();

    state.messages = cached?.messages || [];
    setConfigOptions(saved?.session?.configOptions || []);
    setContextUsage(null);
    renderSessions(); renderMessages(); rememberActiveTab();
    const finishHistoryLoading = cached ? () => {} : showHistoryLoading();
    try {
    const entry = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: false, historyVersion: cached?.historyVersion });
    if (!isCurrent()) return;
    resources.accept(`${profileId}:${sessionId}`, entry.workState || {});
    selected().sessionId = sessionId; rememberActiveTab(); if (entry.init) acceptInit(entry.init); acceptSession(entry.session);
    restoreTranscript(entry, item, sessionId, cached);
    renderSessions(); renderMessages(); finishHistoryLoading();
    onHistoryReady?.();
    if (!connect) { void refreshProfileModels(selected()); return; }
    if (!await ensureConnected(item) || !isCurrent()) return;
    const currentTranscript = { messages: state.messages };
    const currentVersion = item.conversations?.find(row => row.sessionId === sessionId)?.historyVersion;
    const connected = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: true, historyVersion: currentVersion });
    if (!isCurrent()) return;
    if (connected.init) acceptInit(connected.init);
    acceptSession(connected.session); restoreTranscript(connected, item, sessionId, currentTranscript); renderMessages();
    await applyPendingModelOptions();
    // P2: secondary profile metadata (models/credits) refreshes after the session is interactive.
    void refreshProfileModels(selected());
    // Context is restored from cached/live updates; missing usage does not trigger a CLI query.
    if (!state.busy) void drainQueue();
    } finally { finishHistoryLoading(); }
  }
  function selectInstance(id) {
    const previous = selected();
    if (previous?.sessionId) saveTranscript(previous, previous.sessionId);
    conversationScope.invalidate();
    historyScope.invalidate();
    $('#connection-error').classList.add('hidden');
    persistChatWork();
    const previousId = state.selected;
    if (state.source) state.source.close();
    if (previousId && previousId !== id) void api('/api/release', 'POST', { id: previousId }).catch(() => {});
    state.selected = id; state.messages = []; state.commands = []; state.modes = []; state.advertisedCommands = []; closeSlashSearch(); state.initialized = null; setConfigOptions([]); setContextUsage(null);
    renderCreditPlaceholder(); renderUsage();
    rememberActiveTab();
    if (!state.focus) { resetLogin(); restoreLogin(); }
    if (state.focus === id) state.focus = null;
    syncFocusEvents();
    const item = selected();
    if (item) {
      const loading = loadSession(item.sessionId, {
        onHistoryReady: () => { if (state.selected === id && !state.source) connectEvents(selected()); },
      });
      const current = conversationScope.capture();
      void loading.then(() => { if (current()) void refreshCredits(); })
        .catch(error => { if (current()) toast(error); });
    }
    render();
  }
  return { sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession, messageCache };
}
