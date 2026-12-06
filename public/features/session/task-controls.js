import { api } from '../../modules/api.js';
import { $, toast } from '../../modules/ui.js';

export function createTaskControls({ state, selected, focused, sessionActivity, activityFor, queueKey, connectionStatus, clearConnection, render, renderMessages, renderAccountStatus, renderList, conversationScope }) {
  const stopGenerations = new Map();
  const stoppingProfiles = new Set();
  function clearProfileActivity(id) {
    for (const [key, activity] of sessionActivity) {
      if (!key.startsWith(`${id}:`)) continue;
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
  }
  async function disconnectProfile(item, { notify = true } = {}) {
    if (!item || stoppingProfiles.has(item.id)) return;
    stoppingProfiles.add(item.id);
    stopGenerations.set(item.id, (stopGenerations.get(item.id) || 0) + 1);
    renderAccountStatus(); renderCancelReply();
    try {
      await api(`/api/instances/${item.id}/stop`, 'POST', {});
      clearConnection(item.id);
      clearProfileActivity(item.id);
      item.activeSessionIds = [];
      item.status = 'stopped';
      item.loginPending = false;
      if (focused()?.id === item.id) $('#connection-error').classList.add('hidden');
      if (selected()?.id === item.id) render(); else { renderAccountStatus(); renderList(); }
      if (notify) toast('已手动断开');
    } catch (e) { toast(e); }
    finally {
      stoppingProfiles.delete(item.id);
      if (focused()?.id === item.id) renderAccountStatus();
      if (selected()?.id === item.id) renderCancelReply();
    }
  }
  function renderCancelReply() {
    const button = $('#cancel-reply'), item = selected();
    const status = connectionStatus(item, item?.status);
    const active = state.replyPending || state.compacting;
    const connectingBusy = state.busy && !active && status === 'connecting';
    const stopping = !!item && stoppingProfiles.has(item.id);
    const forceReady = active && state.cancelRequested && state.cancelForceReady && Boolean(activityFor().serverTask?.taskId);
    const label = stopping ? '正在断开…'
      : connectingBusy ? '取消并断开连接'
      : forceReady ? '停止无响应，点击强制停止当前任务'
      : state.cancelRequested ? (state.compacting ? '正在停止压缩…' : '正在停止…')
      : state.compacting ? '停止压缩' : '停止回复';
    const visible = (active && (status === 'running' || status === 'connecting')) || connectingBusy;
    button.classList.toggle('hidden', !visible);
    button.disabled = stopping || (active && state.cancelRequested && !forceReady);
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  async function cancelReply() {
    const item = selected();
    if (!item || stoppingProfiles.has(item.id)) return;
    const compacting = state.compacting;
    const active = state.replyPending || compacting;
    const status = connectionStatus(item, item.status);
    if (!active && state.busy && status === 'connecting') {
      await disconnectProfile(item);
      return;
    }
    if (!active || !item.sessionId) return;
    const activity = activityFor(), key = queueKey();
    const current = conversationScope.capture();
    const target = { sessionId: item.sessionId, taskId: activity.serverTask?.taskId };
    if (activity.cancelRequested) {
      if (activity.cancelForceReady && target.taskId) {
        try { await api(`/api/instances/${item.id}/cancel`, 'POST', { ...target, force: true }); }
        catch (error) { if (current()) toast(error); }
      }
      return;
    }
    state.cancelRequested = true;
    activity.cancelForceReady = false;
    clearTimeout(activity.cancelForceTimer);
    activity.cancelForceTimer = setTimeout(() => {
      activity.cancelForceTimer = null;
      if (activity.cancelRequested && (activity.replyPending || activity.compacting)) {
        activity.cancelForceReady = true;
        if (current() && queueKey() === key) renderCancelReply();
      }
    }, 2500);
    if (!compacting) for (const message of state.messages) if (message.role === 'tool' && !['completed', 'failed', 'cancelled'].includes(message.status)) message.status = 'cancelled';
    renderMessages(true); renderCancelReply();
    // Cancel this reply only; queue run/stop is controlled by its header button.
    try { await api(`/api/instances/${item.id}/cancel`, 'POST', target); }
    catch (error) {
      if (target.taskId && activity.serverTask?.taskId !== target.taskId) return;
      clearTimeout(activity.cancelForceTimer);
      activity.cancelForceTimer = null;
      if (activity.replyPending || activity.compacting) activity.cancelForceReady = true;
      else activity.cancelRequested = false;
      if (current() && queueKey() === key) renderCancelReply();
      if (current()) toast(error, { prefix: compacting ? '停止压缩失败：' : '停止失败：', suffix: '' });
    }
  }
  return { disconnectProfile, renderCancelReply, cancelReply, stopGenerations, stoppingProfiles };
}
