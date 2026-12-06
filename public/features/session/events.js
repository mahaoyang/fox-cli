import { connectProfileEvents } from '../../core/profile-events.js';
import { acceptTaskActivity } from '../../modules/session-activity.js';
import { clearConnection } from '../../modules/connection-state.js';
import { api } from '../../modules/api.js';
import { $ } from '../../modules/ui.js';

// The per-account server-sent event stream: tasks, activity, queue, status and ACP updates for the selected account.
export function createSessionEvents({ acceptUsage, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, conversationScope, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshCredits, refreshProfileModels, rememberActiveTab, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, replayHistory, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, state }) {
  function connectEvents(item) {
    const { source, on: onEvent } = connectProfileEvents(item.id, source => state.source === source && state.selected === item.id);
    state.source = source;
    let connected = false, recovery;
    const entryFor = sessionId => item.conversations?.find(row => row.sessionId === sessionId);
    function applyUpdate(packet) {
      const entry = entryFor(packet.sessionId);
      if (entry && packet.historyVersion) entry.historyVersion = packet.historyVersion;
      handleUpdate(packet);
    }
    function recoverTranscript() {
      const sessionId = item.sessionId;
      if (!sessionId) return;
      const current = conversationScope.capture();
      const request = { sessionId, packets: [], current };
      recovery = request;
      const query = new URLSearchParams({ sessionId });
      const version = entryFor(sessionId)?.historyVersion;
      if (version) query.set('historyVersion', version);
      void api(`/api/instances/${item.id}/session-transcript?${query}`).then(snapshot => {
        if (!current() || recovery !== request) return;
        if (Array.isArray(snapshot.events)) {
          state.messages = [];
          replayHistory(snapshot.events);
          const entry = entryFor(sessionId);
          if (entry) entry.historyVersion = snapshot.historyVersion;
          renderMessages();
        }
        const [epoch, revision] = snapshot.historyVersion?.split(':') || [];
        for (const packet of request.packets) {
          const [packetEpoch, packetRevision] = packet.historyVersion?.split(':') || [];
          if (packetEpoch !== epoch || Number(packetRevision) > Number(revision)) applyUpdate(packet);
        }
      }).catch(() => {
        if (current() && recovery === request) request.packets.forEach(applyUpdate);
      }).finally(() => { if (recovery === request) recovery = null; });
    }
    onEvent('fox-live', e => document.dispatchEvent(new CustomEvent('fox-live', { detail: { id: item.id, ...e } })));
    onEvent('ready', () => {
      if (connected) recoverTranscript();
      connected = true;
      document.dispatchEvent(new Event('fox-live-reconnect'));
    });
    onEvent('session-defaults', data => composerDefaults.accept(item, data));
    onEvent('account-usage', data => acceptUsage(item, data));
    onEvent('queue', data => acceptQueueSnapshot(item, data));
    onEvent('queue-attention', data => { activityFor(`${item.id}:${data.sessionId}`).queueAttention = data.message; if (data.sessionId === item.sessionId) renderQueue(); });
    onEvent('session-created', data => { applyCreatedSession(item, data, item.sessionId === data.previousSessionId); });
    onEvent('task', task => {
      acceptTaskSnapshot(item, task);
      if (item.provider === 'ccr' && task.kind === 'prompt' && task.finishedAt) {
        void refreshCredits(true, item, true, true);
      }
    });
    onEvent('activity', ({ sessionId, running }) => {
      item.activeSessionIds = (item.activeSessionIds || []).filter(id => id !== sessionId);
      if (running) item.activeSessionIds.push(sessionId);
      const activity = activityFor(`${item.id}:${sessionId}`);
      if (!activity.localRequest) { activity.busy = running; activity.replyPending = running; }
      if (state.selected === item.id) { renderSessions(); if (item.sessionId === sessionId) renderMessages(); }
    });
    onEvent('ready', data => { if (state.selected !== item.id) return; if (data.settings) composerDefaults.accept(item, { settings: data.settings, settingsSource: data.settingsSource }); item.status = data.status;
      for (const [key, activity] of sessionActivity) if (key.startsWith(`${item.id}:`)) { activity.serverTask = null; activity.queueDraining = false; activity.queueMayContinue = false; activity.queuePauseReason = null; if (!activity.localRequest) { activity.busy = false; activity.replyPending = false; activity.compacting = false; } }
      item.activeSessionIds = data.activeSessionIds || [];
      for (const [key, activity] of sessionActivity) if (key.startsWith(`${item.id}:`) && !activity.localRequest && activity.replyPending) {
        activity.busy = false; activity.replyPending = false;
      }
      for (const sid of item.activeSessionIds) {
        const activity = activityFor(`${item.id}:${sid}`);
        if (!activity.localRequest) { activity.busy = true; activity.replyPending = true; }
      }
      for (const task of data.tasks || []) acceptTaskSnapshot(item, task);
      for (const queue of data.queues || []) acceptQueueSnapshot(item, queue);
      setStatus(data.status); renderSessions(); renderMessages(); if (data.status === 'running') void refreshProfileModels(item);  });
    // Status broadcasts describe runtime state; navigation belongs to explicit
    // selection/creation acknowledgements, which also migrate drafts atomically.
    onEvent('status', data => {
      if (state.selected !== item.id) return;
      item.status = data.status; if ('loginPending' in data) item.loginPending = data.loginPending;
      if (data.status === 'stopped') {
        clearConnection(item.id);
        item.activeSessionIds = [];
        for (const [key, activity] of sessionActivity) {
          if (!key.startsWith(`${item.id}:`)) continue;
          clearTimeout(activity.cancelForceTimer);
          activity.cancelForceTimer = null;
          activity.serverTask = null;
          activity.busy = false;
          activity.replyPending = false;
          activity.compacting = false;
          activity.cancelRequested = false;
          activity.cancelForceReady = false;
          activity.queueDraining = false;
        }
        renderCreditPlaceholder(); setContextUsage(null); renderCancelReply();
      }
      if (state.selected === item.id) rememberActiveTab(); renderSessions();
      if (data.init) acceptInit(data.init); if (data.session && data.sessionId === item.sessionId && !hasSessionLoad(item.id)) acceptSession(data.session); setStatus(data.status); renderList();
    });
    onEvent('conversations', data => {
      // Hydrate work before publishing selection: rendering an empty queue/draft can
      // otherwise enqueue an empty save that overwrites the restored session.
      for (const entry of data.conversations || []) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState || {});
      // The selected tab belongs to the UI, never to a delayed server snapshot.
      delete data.sessionId;
      Object.assign(item, data);
      if (state.selected === item.id) renderSessions();
    });
    onEvent('initialized', e => acceptInit(e));
    onEvent('login', e => { const d = e; loginInfo.set(item.id, d); if (focused()?.id === item.id) showLogin(d); });
    onEvent('login-exit', e => { const d = e; item.loginPending = false; loginInfo.delete(item.id); if (focused()?.id !== item.id) return; resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
    onEvent('model-options', e => { if (state.selected === item.id && !item.sessionId) { setConfigOptions(e.configOptions || []); rebuildCommands(); if (!$('#model-modal').classList.contains('hidden')) openModels(); } });
    onEvent('acp-update', packet => {
      if (recovery?.sessionId === packet.sessionId && recovery.current()) {
        if (recovery.packets.length < 4096) {
          recovery.packets.push(packet);
          return;
        }
        const previous = recovery;
        recovery = null;
        previous.packets.forEach(applyUpdate);
      }
      applyUpdate(packet);
    });
    onEvent('permission', e => showPermission(e, item.id));
    onEvent('external-url', e => showExternalUrl(e));
  }
  function acceptTaskSnapshot(item, task) {
    const key = `${item.id}:${task.sessionId}`, activity = activityFor(key);
    if (!acceptTaskActivity(activity, task)) return;
    if (queueKey() === key) {
      if (task.kind === 'model' && task.status === 'succeeded' && task.result?.session) setConfigOptions(task.result.session.configOptions || []);
      renderSessions(); renderQueue(); renderMessages();
    }
  }
  return { connectEvents };
}
