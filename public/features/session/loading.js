import { beginConnection } from '../../core/connection-state.js';
import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { createHistorySnapshot } from '../history/snapshot.js';
import { completeHistoryPage, historyPageReader } from '../history/pages.js';
import { createHistoryPageBuffer } from '../history/page-buffer.js';
import { createHistoryRestoreQueue } from '../history/restore-queue.js';
import { createSessionMessageCache } from '../conversation/session-message-cache.js';

// Opening a session: restores its history and work state, connects the CLI, and keeps overlapping loads from racing each other.
export function createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions, connectEvents, conversationScope, drainQueue, ensureConnected, persistChatWork, refreshCredits, refreshProfileModels, rememberActiveTab, render, renderCreditPlaceholder, renderMessages, renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading, historyView, closeSlashSearch, state, syncFocusEvents }) {
  const sessionLoads = new Map();
  const historyQueue = createHistoryRestoreQueue({ showHistoryLoading });
  const messageCache = createSessionMessageCache();
  let transcript, buffer;
  const cacheKey = (profileId, sessionId) => `${profileId}:${sessionId}`;
  const transcriptReader = (profileId, sessionId) =>
    historyPageReader(`/api/instances/${profileId}/session-transcript?sessionId=${encodeURIComponent(sessionId)}`);
  function readPage(sessionId, historyVersion) {
    return transcriptReader(selected().id, sessionId)({ historyVersion, signal: conversationScope.signal() });
  }
  const history = createHistorySnapshot({
    currentView: conversationScope.capture, readPage,
    completePage(sessionId, snapshot, signal) {
      const profileId = selected().id;
      const { filled, reading } = historyView();
      // A null cursor on an existing transcript means the reader has reached the beginning.
      const coverFrom = reading && transcript?.key === cacheKey(profileId, sessionId) ? transcript.before ?? 0 : undefined;
      return completeHistoryPage(snapshot, { filled, coverFrom, signal: AbortSignal.any([signal, conversationScope.signal()]),
        readPage: transcriptReader(profileId, sessionId) });
    },
  });
  async function recoverTranscript() {
    const sessionId = selected()?.sessionId;
    if (!sessionId) return;
    const current = conversationScope.capture();
    const snapshot = await history.read(sessionId, () => readPage(sessionId, transcript?.historyVersion));
    if (current() && Array.isArray(snapshot.events)) {
      replaceHistory(snapshot);
      renderMessages();
    }
  }
  function closeBuffer() { buffer?.close(); buffer = undefined; }
  function hasEarlierHistory() { return transcript?.source === state.messages && !!buffer?.more; }
  function setupBuffer(item, sessionId) {
    closeBuffer();
    if (transcript.before == null) return;
    buffer = createHistoryPageBuffer({
      isCurrent: conversationScope.capture(),
      readPage: transcriptReader(item.id, sessionId),
      before: transcript.before,
      historyVersion: transcript?.historyVersion,
    });
  }
  async function loadEarlierHistory(deadline) {
    const current = buffer;
    const page = await current?.take(deadline);
    if (current !== buffer || !page) return false;
    replayHistory(page.events, { start: page.start, prepend: true });
    transcript.source = state.messages;
    transcript.before = page.before;
    return true;
  }
  function replaceHistory(snapshot) {
    if (!Array.isArray(snapshot.events)) return;
    const item = selected();
    restoreTranscript(snapshot, item, item.sessionId);
    buffer?.prefetch();
  }
  function saveTranscript(item, sessionId) {
    if (!item || !sessionId || !Array.isArray(state.messages)) return;
    const key = cacheKey(item.id, sessionId);
    if (transcript?.key === key) {
      messageCache.set(key, state.messages, transcript.historyVersion, transcript.before, transcript.contextUsage);
    }
  }
  function restoreTranscript(entry, item, sessionId) {
    if (entry.superseded) return;
    const previousContext = Array.isArray(entry.events) ? null : transcript?.contextUsage;
    transcript = { ...transcript, key: cacheKey(item.id, sessionId), historyVersion: entry.historyVersion,
      contextUsage: entry.contextUsage === undefined ? previousContext : entry.contextUsage };
    const saved = item.conversations?.find(row => row.sessionId === sessionId);
    if (saved) {
      saved.historyVersion = entry.historyVersion;
      if ('disconnected' in entry) saved.disconnected = entry.disconnected;
      else if (entry.session) delete saved.disconnected;
    }
    if (Array.isArray(entry.events)) {
      state.messages = [];
      replayHistory(entry.events, { start: entry.historyStart });
      transcript.before = entry.historyBefore ?? null;
      transcript.source = state.messages;
      setupBuffer(item, sessionId);
    }
    if (transcript.contextUsage !== undefined) { setContextUsage(transcript.contextUsage, { invalidate: true }); renderUsage(); }
    if (entry.tail?.length) {
      replayHistory(entry.tail);
      if (saved) saved.historyVersion = entry.tail.at(-1).historyVersion || entry.historyVersion;
    }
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
      if (current()) render();
    });
    sessionLoads.set(key, task);
    if (connect) setStatus();
    return task;
  }
  async function restoreSession(sessionId, connect, onHistoryReady) {
    persistChatWork();
    historyQueue.cancel();
    conversationScope.invalidate();
    if (!sessionId) {
      transcript = null;
      closeBuffer();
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
    const key = cacheKey(profileId, sessionId);
    const entry = messageCache.take(key);
    // A different mode or viewport may need more than the previously cached page.
    const cached = entry?.before != null && !historyView().coversView(entry.messages) ? undefined : entry;
    item.sessionId = sessionId;
    const isCurrent = conversationScope.capture();

    closeBuffer();
    state.messages = cached?.messages || [];
    transcript = cached ? { key, historyVersion: cached.historyVersion, contextUsage: cached.contextUsage,
      before: cached.before, source: state.messages } : null;
    if (cached) setupBuffer(item, sessionId);
    let initialization;
    const ready = await historyQueue.restore({
      cached, current: isCurrent,
      prepare() {
        setConfigOptions(saved?.session?.configOptions || []);
        setContextUsage(null);
        renderSessions(); renderMessages(); rememberActiveTab();
      },
      read: signal => history.read(sessionId, () => api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: false, historyPage: true, historyVersion: cached?.historyVersion }, { signal, timeout: 15000 })),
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
    buffer?.prefetch();
    if (!connect) { void refreshProfileModels(selected()); return; }
    // An idle long transcript can be read while its native thread stays on disk.
    // Sending, changing models, and draining the work queue reattach on demand.
    const work = resources.get(key);
    const queued = work.queueEnabled !== false && work.queue?.length;
    const deferRestore = hasEarlierHistory() && !state.busy && !queued && !work.pendingModelOptions;
    if (!await ensureConnected(item, { accountOnly: deferRestore }) || !isCurrent()) return;
    const currentVersion = transcript?.historyVersion;
    // A slow native restore may continue on the server. Release this window's
    // connection when navigation supersedes it, just as for the history read.
    const signal = conversationScope.signal();
    const connected = await history.read(sessionId, () => api(`/api/instances/${profileId}/select-session`, 'POST', {
      sessionId, connect: true, historyPage: true, deferRestore, historyVersion: currentVersion,
    }, { signal })).catch(error => { if (!signal.aborted) throw error; });
    if (!isCurrent()) return;
    if (connected.init) acceptInit(connected.init);
    acceptSession(connected.session);
    restoreTranscript(connected, item, sessionId);
    buffer?.prefetch();
    renderMessages();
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
    $('#connection-error').classList.add('hidden');
    persistChatWork();
    const previousId = state.selected;
    if (state.source) { state.source.close(); state.source = null; }
    if (previousId && previousId !== id) void api('/api/release', 'POST', { id: previousId }).catch(() => {});
    transcript = null;
    closeBuffer();
    state.selected = id; state.messages = []; state.commands = []; state.modes = []; state.advertisedCommands = []; closeSlashSearch(); state.initialized = null; setConfigOptions([]); setContextUsage(null);
    renderCreditPlaceholder(); renderUsage();
    rememberActiveTab();
    if (!state.focus) { resetLogin(); restoreLogin(); }
    if (state.focus === id) state.focus = null;
    syncFocusEvents();
    void connectSelected();
    render();
  }
  async function connectSelected() {
    const item = selected();
    if (!item) return;
    const loading = loadSession(item.sessionId);
    const current = conversationScope.capture();
    try {
      await loading;
      if (current()) void refreshCredits();
    } catch (error) {
      if (current()) toast(error);
    }
  }
  return { history, recoverTranscript, connectSelected, hasEarlierHistory, loadEarlierHistory, replaceHistory, currentHistoryVersion: () => transcript?.historyVersion, sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession, messageCache };
}
