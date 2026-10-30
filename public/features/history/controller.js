import { rememberSwitch, switchPreference } from '../../modules/preferences.js';
import { reconcileProfiles } from '../../modules/profile-state.js';
import { initHistoryPreview } from '../../modules/session-ui.js';
import { previousAfterDeletion } from '../../modules/selection.js';
import { $, esc, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

export function createHistoryController({ state, selected, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, clearChatWork }) {
  async function archiveCurrentSession() {
    if (state.busy) return toast('请先停止当前任务');
    const item = selected(), sessionId = item?.sessionId;
    if (!sessionId) return;
    const isCurrent = conversationScope.capture();
    saveDraft(); persistChatWork();
    if (!await resources.flush()) return toast('会话状态尚未保存，请重试');
    if (!isCurrent()) return;
    try {
      state.queueMayContinue = false;
      const result = await api(`/api/instances/${item.id}/archive-session`, 'POST', { sessionId });
      item.conversations = item.conversations.filter(e => e.sessionId !== sessionId);
      if (!isCurrent()) { renderSessions(); return; }
      conversationScope.invalidate();
      item.sessionId = result.sessionId;
      state.messages = []; setConfigOptions([]); setContextUsage(null);
      rememberActiveTab(); renderSessions(); renderMessages();
      if (result.sessionId) await loadSession(result.sessionId);
      toast('已归档', { label: '撤销', run: async () => { await restoreArchivedSession(item.id, sessionId); } });
    } catch (e) { toast(e); }
  }
  async function restoreArchivedSession(profileId, sessionId) {
    const isCurrent = conversationScope.latest('resume');
    const entry = await api(`/api/instances/${profileId}/resume-session`, 'POST', { sessionId });
    resources.accept(`${profileId}:${entry.sessionId}`, entry.workState || {});
    const snapshot = await api('/api/state');
    state.instances = reconcileProfiles(state.instances, snapshot.instances);
    if (!isCurrent() || state.selected !== profileId) { renderSessions(); return; }
    await loadSession(entry.sessionId, { connect: false });
    if (selected()?.sessionId === entry.sessionId) focusPromptInput();
  }
  const openHistoryPreview = initHistoryPreview();
  let deleteTarget;
  async function openHistory() {
    const profileId = state.selected;
    const isCurrent = historyScope.latest('list');
    $('#history-modal').classList.remove('hidden'); $('#history-list').textContent = '加载中…'; $('#history-error').classList.add('hidden');
    try {
      const data = await api(`/api/instances/${profileId}/history`);
      if (!isCurrent() || $('#history-modal').classList.contains('hidden')) return;
      $('#history-list').innerHTML = data.sessions.map(s => `<div class="history-row"><div class="history-info"><b>${esc(s.title || s.sessionId)}</b><small class="history-path" title="${esc(s.cwd || '')}">${esc(s.cwd || '')}</small><small>${esc(new Date(s.archivedAt).toLocaleString())} · 已归档</small></div><div class="history-actions"><label class="checkbox-label" title="不自动过期"><input type="checkbox" role="switch" data-keep="${esc(s.sessionId)}" ${s.keep ? 'checked' : ''}>保留</label><button class="text-button" data-preview="${esc(s.sessionId)}">预览</button><button class="text-button" data-resume="${esc(s.sessionId)}">恢复</button><button class="text-button danger" data-delete="${esc(s.sessionId)}">删除</button></div></div>`).join('') || '<div class="history-empty">暂无归档会话</div>';
      document.querySelectorAll('[data-preview]').forEach(b => b.onclick = () => openHistoryPreview(profileId, b.dataset.preview));
      document.querySelectorAll('[data-resume]').forEach(b => b.onclick = async () => {
        if (b.disabled) return; b.disabled = true;
        try {
          await restoreArchivedSession(profileId, b.dataset.resume);
          if (isCurrent()) $('#history-modal').classList.add('hidden');
        } catch (e) { if (!isCurrent()) return; $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
        finally { b.disabled = false; }
      });
      document.querySelectorAll('[data-keep]').forEach(input => input.onchange = async () => {
        input.disabled = true;
        try { await api(`/api/instances/${profileId}/history`, 'PATCH', { sessionId: input.dataset.keep, keep: input.checked }); }
        catch (e) { input.checked = !input.checked; toast(e); }
        finally { input.disabled = false; }
      });
      document.querySelectorAll('[data-delete]').forEach(b => b.onclick = () => showDeleteSession(profileId, data.sessions.find(s => s.sessionId === b.dataset.delete)));
    } catch (e) { if (!isCurrent() || $('#history-modal').classList.contains('hidden')) return; $('#history-list').textContent = ''; $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
  }
  $('#history-sync').onclick = async () => {
    const button = $('#history-sync'), profileId = state.selected, isCurrent = historyScope.capture(); button.disabled = true;
    try {
      await api(`/api/instances/${profileId}/history-sync`, 'POST', {});
      if (isCurrent() && !$('#history-modal').classList.contains('hidden')) await openHistory();
    } catch (e) { toast(e); } finally { button.disabled = false; }
  };
  function renderDeleteSessionScope() {
    const input = $('#cleanup-workspace');
    const cleanFiles = !input.disabled && input.checked;
    $('#delete-session-files').classList.toggle('hidden', !cleanFiles);
    $('#delete-session-preserve').textContent = input.disabled
      ? '外部工作目录及全部文件、所属配置、登录信息及其他会话。'
      : cleanFiles
        ? '所属配置、登录信息及其他会话。'
        : '此会话的目录及全部文件、所属配置、登录信息及其他会话。';
  }
  function showDeleteSession(profileId, entry) {
    deleteTarget = { profileId, sessionId: entry.sessionId };
    $('#delete-session-name').textContent = entry.title || '当前会话';
    $('#delete-session-native').classList.toggle('hidden', !entry.ownsNative);
    $('#cleanup-label').classList.remove('hidden');
    $('#cleanup-label').classList.toggle('is-disabled', !entry.canCleanWorkspace);
    $('#cleanup-label').title = entry.canCleanWorkspace ? '' : '外部目录禁止随会话删除';
    $('#cleanup-workspace').disabled = !entry.canCleanWorkspace;
    $('#cleanup-workspace').checked = Boolean(entry.canCleanWorkspace) && switchPreference('cleanup-workspace', true);
    renderDeleteSessionScope();
    $('#delete-session-error').classList.add('hidden'); $('#delete-session-modal').classList.remove('hidden');
  }
  $('#history-open').onclick = openHistory;
  $('#history-close').onclick = () => { historyScope.invalidate(); $('#history-modal').classList.add('hidden'); };
  $('#delete-chat').onclick = archiveCurrentSession;
  $('#delete-session-cancel').onclick = () => $('#delete-session-modal').classList.add('hidden');
  $('#delete-session-confirm').onclick = async () => {
    const target = { ...deleteTarget }, activity = activityFor(`${deleteTarget.profileId}:${deleteTarget.sessionId}`);
    if (activity.busy) return; activity.busy = true; $('#delete-session-confirm').disabled = true;
    const profile = state.instances.find(item => item.id === target.profileId);
    const previousSessionId = previousAfterDeletion(profile?.conversations || [], target.sessionId, 'sessionId');
    let selectNext = false;
    try {
      const result = await api(`/api/instances/${target.profileId}/delete-session`, 'POST', { sessionId: target.sessionId, cleanWorkspace: !$('#cleanup-workspace').disabled && $('#cleanup-workspace').checked });
      clearChatWork(target.profileId, target.sessionId);
      if (state.selected === target.profileId) {
        selected().conversations = (selected().conversations || []).filter(s => s.sessionId !== target.sessionId);
        if (selected().sessionId === target.sessionId || !selected().sessionId) { selected().sessionId = previousSessionId; state.messages = []; setContextUsage(null); selectNext = !!previousSessionId; }
        rememberActiveTab();
        renderSessions(); renderMessages();
      }
      $('#delete-session-modal').classList.add('hidden'); if (result.warning && state.selected === target.profileId) toast(result.warning);
      activity.busy = false;
      if (selectNext) await loadSession(previousSessionId).catch(e => toast(e));
      if (!$('#history-modal').classList.contains('hidden')) await openHistory();
    } catch (e) { $('#delete-session-error').textContent = e.message; $('#delete-session-error').classList.remove('hidden'); }
    finally { activity.busy = false; $('#delete-session-confirm').disabled = false; }
  };

  $('#cleanup-workspace').onchange = () => { rememberSwitch('cleanup-workspace', $('#cleanup-workspace').checked); renderDeleteSessionScope(); };
}
