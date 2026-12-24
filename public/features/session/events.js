import { acceptPromptResult } from '../composer/prompt-request.js';
import { connectProfileEvents } from '../../core/profile-events.js';
import { acceptTaskActivity } from '../../core/session-activity.js';
import { clearConnection } from '../../core/connection-state.js';

// The per-account server-sent event stream: tasks, activity, queue, status and ACP updates for the selected account.
export function createSessionEvents({ bindProfileExtensions, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, history, recoverTranscript, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshProfileModels, reportQueueAttention, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, dismissPermission, state }) {
  function connectEvents(item) {
    const { source, on: onEvent } = connectProfileEvents(item.id, source => state.source === source && state.selected === item.id);
    state.source = source;
    let connected = false;
    function recoverWork(queue) {
      const key = `${item.id}:${queue.sessionId}`;
      if (!(queue.workRevision > (resources.get(key).revision || 0))) return;
      void resources.read(key).then(workState => {
        if (state.source !== source || (resources.get(key).revision || 0) > (workState.revision || 0)) return;
        if (queue.sessionId === '@new') {
          item.workState = workState;
          resources.accept(key, workState);
          if (!item.sessionId) renderSessions();
          return;
        }
        if (!item.conversations?.some(row => row.sessionId === queue.sessionId) || activityFor(key).queueGeneration !== queue.generation) return;
        acceptQueueSnapshot(item, { ...queue, workState });
      }).catch(error => {
        if (state.source === source) reportQueueAttention(key, error.message);
      });
    }
    onEvent('ready', data => {
      if (Number.isInteger(data.cliThreshold)) composerDefaults.applyThreshold(item.provider, data.cliThreshold, data.thresholdRevision);
      if (connected) void recoverTranscript().catch(() => {});
      connected = true;
    });
    onEvent('cli-threshold', data => composerDefaults.applyThreshold(item.provider, data.cliThreshold, data.thresholdRevision));
    onEvent('session-defaults', data => composerDefaults.accept(item, data));
    onEvent('queue', data => acceptQueueSnapshot(item, data));
    onEvent('queue-attention', ({ sessionId, message }) => reportQueueAttention(`${item.id}:${sessionId}`, message));
    onEvent('session-created', data => { applyCreatedSession(item, data, item.sessionId === data.previousSessionId); });
    onEvent('task', task => acceptTaskSnapshot(item, task));
    bindProfileExtensions?.(item, onEvent);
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
      recoverWork({ sessionId: '@new', workRevision: data.newWorkRevision });
      for (const queue of data.queues || []) {
        acceptQueueSnapshot(item, queue);
        recoverWork(queue);
      }
      setStatus(); renderSessions(); renderMessages(); if (data.status === 'running') void refreshProfileModels(item);  });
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
      renderSessions();
      if (data.init) acceptInit(data.init); if (data.session && data.sessionId === item.sessionId && !hasSessionLoad(item.id)) acceptSession(data.session); setStatus(); renderList();
    });
    onEvent('conversations', data => {
      // Hydrate work before publishing selection: rendering an empty queue/draft can
      // otherwise enqueue an empty save that overwrites the restored session.
      for (const entry of data.conversations || []) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState || {}, entry.handoffGroup);
      // The selected tab belongs to the UI, never to a delayed server snapshot.
      delete data.sessionId;
      Object.assign(item, data);
      if (state.selected === item.id) renderSessions();
    });
    onEvent('initialized', e => acceptInit(e));
    onEvent('login', e => { const d = e; loginInfo.set(item.id, d); if (focused()?.id === item.id) showLogin(d); });
    onEvent('login-exit', e => { const d = e; item.loginPending = false; loginInfo.delete(item.id); if (focused()?.id !== item.id) return; resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
    onEvent('model-options', e => { if (state.selected === item.id && !item.sessionId) { setConfigOptions(e.configOptions || []); rebuildCommands(); if (document.querySelector('.model-surface:not(.hidden)')) openModels(); } });
    onEvent('acp-update', packet => {
      if (!history.record(packet)) return;
      const entry = item.conversations?.find(row => row.sessionId === packet.sessionId);
      if (entry && packet.historyVersion) entry.historyVersion = packet.historyVersion;
      handleUpdate(packet);
    });
    onEvent('permission', e => showPermission(e, item.id));
    onEvent('permission-dismissed', e => dismissPermission?.(e, item.id));
    onEvent('external-url', e => showExternalUrl(e));
  }
  function acceptTaskSnapshot(item, task) {
    acceptPromptResult(item.id, task);
    const key = `${item.id}:${task.sessionId}`, activity = activityFor(key);
    if (!acceptTaskActivity(activity, task)) return;
    if (queueKey() === key) {
      if (task.kind === 'model' && task.status === 'succeeded' && task.result?.session) setConfigOptions(task.result.session.configOptions || []);
      renderSessions(); renderQueue(); renderMessages();
    }
  }
  return { connectEvents };
}
