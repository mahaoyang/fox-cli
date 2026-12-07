import { beginConnection } from '../../modules/connection-state.js';
import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { createHistoryRestoreQueue } from '../history/restore-queue.js';
import { createSessionMessageCache } from '../../modules/session-message-cache.js';

// Opening a session: restores its history and work state, connects the CLI, and keeps overlapping loads from racing each other.
export function createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions, connectEvents, conversationScope, drainQueue, ensureConnected, historyScope, persistChatWork, refreshCredits, refreshProfileModels, rememberActiveTab, render, renderCreditPlaceholder, renderMessages, renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading, closeSlashSearch, state, syncFocusEvents }) {
  const sessionLoads = new Map();
  const historyQueue = createHistoryRestoreQueue({ showHistoryLoading });
  const messageCache = createSessionMessageCache({ maxEntries: 8, maxBytes: 12 * 1024 * 1024 });
  let transcript;
  const cacheKey = (profileId, sessionId) => `${profileId}:${sessionId}`;
  function saveTranscript(item, sessionId) {
    if (!item || !sessionId || !Array.isArray(state.messages)) return;
    const key = cacheKey(item.id, sessionId);
    if (transcript?.key === key) messageCache.set(key, state.messages, transcript.historyVersion);
  }
  function restoreTranscript(entry, item, sessionId) {
    transcript = { key: cacheKey(item.id, sessionId), historyVersion: entry.historyVersion };
    const saved = item.conversations?.find(row => row.sessionId === sessionId);
    if (saved) saved.historyVersion = entry.historyVersion;
    if (Array.isArray(entry.events)) {
      state.messages = [];
      replayHistory(entry.events);
    }
    if (entry.contextUsage !== undefined) { setContextUsage(entry.contextUsage, { invalidate: true }); renderUsage(); }
  }
  function invalidateSession(profileId, sessionId) { messageCache.delete(cacheKey(profileId, sessionId)); }
  function hasSessionLoad(profileId) { return [...sessionLoads.keys()].some(key => key.startsWith(`${profileId}:`)); }
  function loadSession(sessionId, { connect = true, onHistoryReady } = {}) {
    const profileId = state.selected;
    const finishConnection = connect ? beginConnection(profileId) : () => {};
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
    if (connect) setStatus(selected()?.status);
    return task;
  }
  async function restoreSession(sessionId, connect, onHistoryReady) {
    persistChatWork();
    conversationScope.invalidate();
    if (!sessionId) {
      transcript = null;
      state.messages = []; renderMessages();
      if (!state.source) connectEvents(selected());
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

    transcript = cached ? { key, historyVersion: cached.historyVersion } : null;
    state.messages = cached?.messages || [];
    let initialization;
    const ready = await historyQueue.restore({
      cached, current: isCurrent,
      prepare() {
        setConfigOptions(saved?.session?.configOptions || []);
        setContextUsage(null);
        renderSessions(); renderMessages(); rememberActiveTab();
      },
      read: () => api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: false, historyVersion: cached?.historyVersion }),
      commit(entry) {
        initialization = entry.init;
        resources.accept(key, entry.workState || {});
        acceptSession(entry.session);
        restoreTranscript(entry, item, sessionId);
        renderSessions(); renderMessages();
      },
    });
    if (!ready || !isCurrent()) return;
    if (!state.source) connectEvents(item);
    if (initialization) acceptInit(initialization);
    onHistoryReady?.();
    if (!connect) { void refreshProfileModels(selected()); return; }
    if (!await ensureConnected(item) || !isCurrent()) return;
    const currentVersion = transcript?.historyVersion;
    const connected = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: true, historyVersion: currentVersion });
    if (!isCurrent()) return;
    if (connected.init) acceptInit(connected.init);
    acceptSession(connected.session); restoreTranscript(connected, item, sessionId); renderMessages();
    await applyPendingModelOptions();
    if (!isCurrent()) return;
    // P2: secondary profile metadata (models/credits) refreshes after the session is interactive.
    void refreshProfileModels(selected());
    // Context is restored from cached/live updates; missing usage does not trigger a CLI query.
    if (!state.busy) void drainQueue();
  }
  function selectInstance(id) {
    const previous = selected();
    if (previous?.sessionId) saveTranscript(previous, previous.sessionId);
    conversationScope.invalidate();
    historyScope.invalidate();
    $('#connection-error').classList.add('hidden');
    persistChatWork();
    const previousId = state.selected;
    if (state.source) { state.source.close(); state.source = null; }
    if (previousId && previousId !== id) void api('/api/release', 'POST', { id: previousId }).catch(() => {});
    transcript = null;
    state.selected = id; state.messages = []; state.commands = []; state.modes = []; state.advertisedCommands = []; closeSlashSearch(); state.initialized = null; setConfigOptions([]); setContextUsage(null);
    renderCreditPlaceholder(); renderUsage();
    rememberActiveTab();
    if (!state.focus) { resetLogin(); restoreLogin(); }
    if (state.focus === id) state.focus = null;
    syncFocusEvents();
    const item = selected();
    if (item) {
      const loading = loadSession(item.sessionId);
      const current = conversationScope.capture();
      void loading.then(() => { if (current()) void refreshCredits(); })
        .catch(error => { if (current()) toast(error); });
    }
    render();
  }
  return { sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession, messageCache };
}
