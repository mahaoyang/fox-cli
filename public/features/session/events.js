import { acceptTaskActivity } from '../../modules/session-activity.js';
import { clearConnection } from '../../modules/connection-state.js';
import { $ } from '../../modules/ui.js';

// The per-account server-sent event stream: tasks, activity, queue, status and ACP updates for the selected account.
export function createSessionEvents({ acceptUsage, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshCredits, refreshProfileModels, rememberActiveTab, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, state }) {
  function connectEvents(item) {
    const src = new EventSource(`/api/events/${item.id}`); state.source = src;
    const onEvent = (name, handler) => src.addEventListener(name, event => {
      if (state.source === src && state.selected === item.id) handler(event);
    });
    onEvent('fox-live', e => document.dispatchEvent(new CustomEvent('fox-live', { detail: { id: item.id, ...JSON.parse(e.data) } })));
    onEvent('ready', () => document.dispatchEvent(new Event('fox-live-reconnect')));
    onEvent('session-defaults', e => composerDefaults.accept(item, JSON.parse(e.data)));
    onEvent('account-usage', e => acceptUsage(item, JSON.parse(e.data)));
    onEvent('queue', e => acceptQueueSnapshot(item, JSON.parse(e.data)));
    onEvent('queue-attention', e => { const data = JSON.parse(e.data); activityFor(`${item.id}:${data.sessionId}`).queueAttention = data.message; if (data.sessionId === item.sessionId) renderQueue(); });
    onEvent('session-created', e => { const data = JSON.parse(e.data); applyCreatedSession(item, data, item.sessionId === data.previousSessionId); });
    onEvent('task', e => {
      const task = JSON.parse(e.data);
      acceptTaskSnapshot(item, task);
      if (item.provider === 'ccr' && task.kind === 'prompt' && task.finishedAt) {
        void refreshCredits(true, item, true, true);
      }
    });
    onEvent('activity', e => {
      const { sessionId, running } = JSON.parse(e.data);
      item.activeSessionIds = (item.activeSessionIds || []).filter(id => id !== sessionId);
      if (running) item.activeSessionIds.push(sessionId);
      const activity = activityFor(`${item.id}:${sessionId}`);
      if (!activity.localRequest) { activity.busy = running; activity.replyPending = running; }
      if (state.selected === item.id) { renderSessions(); if (item.sessionId === sessionId) renderMessages(); }
    });
    onEvent('ready', e => { const data = JSON.parse(e.data); if (state.selected !== item.id) return; if (data.settings) composerDefaults.accept(item, { settings: data.settings, settingsSource: data.settingsSource }); item.status = data.status;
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
    onEvent('status', e => {
      if (state.selected !== item.id) return;
      const data = JSON.parse(e.data); item.status = data.status; if ('loginPending' in data) item.loginPending = data.loginPending;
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
    onEvent('conversations', e => {
      const data = JSON.parse(e.data);
      // Hydrate work before publishing selection: rendering an empty queue/draft can
      // otherwise enqueue an empty save that overwrites the restored session.
      for (const entry of data.conversations || []) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState || {});
      // The selected tab belongs to the UI, never to a delayed server snapshot.
      delete data.sessionId;
      Object.assign(item, data);
      if (state.selected === item.id) renderSessions();
    });
    onEvent('initialized', e => acceptInit(JSON.parse(e.data)));
    onEvent('login', e => { const d = JSON.parse(e.data); loginInfo.set(item.id, d); if (focused()?.id === item.id) showLogin(d); });
    onEvent('login-exit', e => { const d = JSON.parse(e.data); item.loginPending = false; loginInfo.delete(item.id); if (focused()?.id !== item.id) return; resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
    onEvent('model-options', e => { if (state.selected === item.id && !item.sessionId) { setConfigOptions(JSON.parse(e.data).configOptions || []); rebuildCommands(); if (!$('#model-modal').classList.contains('hidden')) openModels(); } });
    onEvent('acp-update', e => {
      const packet = JSON.parse(e.data);
      if (packet.sessionId && packet.historyVersion) {
        const entry = item.conversations?.find(row => row.sessionId === packet.sessionId);
        if (entry) entry.historyVersion = packet.historyVersion;
      }
      handleUpdate(packet);
    });
    onEvent('permission', e => showPermission(JSON.parse(e.data), item.id));
    onEvent('external-url', e => showExternalUrl(JSON.parse(e.data)));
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
