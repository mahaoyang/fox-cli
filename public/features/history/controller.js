import { browserPreference, rememberBrowserPreference, rememberSwitch, switchPreference } from '../../modules/preferences.js';
import { bindSortable } from '../../modules/sortable.js';
import { reconcileProfiles } from '../../modules/profile-state.js';
import { initHistoryPreview } from './preview.js';
import { previousAfterDeletion } from '../../modules/selection.js';
import { $, esc, toast, confirmAction } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { providerFor } from '../../../shared/policies/providers.js';
import { enabledCleanupKinds, runCleanup } from '../../modules/cleanup.js';

export function createHistoryController({ openSessionTab, state, selected, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession = () => {}, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, releaseActivity, clearChatWork }) {
  async function archiveCurrentSession() {
    if (state.busy) return toast('请先停止当前任务');
    const item = selected(), sessionId = item?.sessionId;
    if (!sessionId) return;
    const isCurrent = conversationScope.capture();
    saveDraft(); persistChatWork();
    if (!await resources.flush()) return toast('保存中...');
    if (!isCurrent()) return;
    try {
      state.queueMayContinue = false;
      const result = await api(`/api/instances/${item.id}/archive-session`, 'POST', { sessionId });
      releaseActivity(`${item.id}:${sessionId}`);
      item.conversations = item.conversations.filter(e => e.sessionId !== sessionId);
      if (!isCurrent()) { renderSessions(); return; }
      conversationScope.invalidate();
      item.sessionId = result.sessionId;
      state.messages = []; setConfigOptions([]); setContextUsage(null);
      rememberActiveTab(); renderSessions(); renderMessages();
      if (result.sessionId) await loadSession(result.sessionId);
      toast('会话已关闭', { label: '撤销', run: () => restoreArchivedSession(item.id, sessionId) });
    } catch (e) { toast(e); }
  }
  async function archiveSessionTab(profileId, sessionId) {
    const profile = state.instances.find(x => x.id === profileId);
    if (!profile) return;
    if (profileId === state.selected && sessionId === profile.sessionId) return archiveCurrentSession();
    if (activityFor(`${profileId}:${sessionId}`).busy || profile.activeSessionIds?.includes(sessionId)) return toast('该会话正在回复，请先停止');
    try {
      const result = await api(`/api/instances/${profileId}/archive-session`, 'POST', { sessionId });
      releaseActivity(`${profileId}:${sessionId}`);
      profile.conversations = (profile.conversations || []).filter(e => e.sessionId !== sessionId);
      if (profile.sessionId === sessionId) profile.sessionId = result.sessionId;
      renderSessions();
    } catch (e) { toast(e); }
  }
  async function restoreArchivedSession(profileId, sessionId, { activate = true } = {}) {
    const isCurrent = conversationScope.latest('resume');
    const entry = await api(`/api/instances/${profileId}/resume-session`, 'POST', { sessionId, historyPage: true });
    resources.accept(`${profileId}:${entry.sessionId}`, entry.workState || {});
    const snapshot = await api('/api/state');
    state.instances = reconcileProfiles(state.instances, snapshot.instances);
    if (!isCurrent()) { renderSessions(); return; }
    if (!activate && profileId !== state.selected) { renderSessions(); return; }
    if (profileId !== state.selected) { openSessionTab(profileId, entry.sessionId); return; }
    await loadSession(entry.sessionId, { connect: false, onHistoryReady: focusPromptInput });
  }
  const openHistoryPreview = initHistoryPreview();
  let deleteTarget;
  // Manual order of history rows is a browser preference (like tab order); rows without a stored rank fall back to newest-closed first.
  const historyKey = s => `${s.profileId}:${s.sessionId}`;
  const historyOrder = () => { try { const value = JSON.parse(browserPreference('history-order', '[]')); return Array.isArray(value) ? value : []; } catch { return []; } };
  const GRIP = '<svg viewBox="0 0 12 16"><circle cx="4" cy="3" r="1"/><circle cx="8" cy="3" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="4" cy="13" r="1"/><circle cx="8" cy="13" r="1"/></svg>';
  const when = value => { const d = new Date(value); return Number.isNaN(+d) ? '' : d.toLocaleString(undefined, { hour12: false }); };
  let historyItems = [];
  const historyRow = s => `<div class="history-row${s.keep ? ' is-keep' : ''}" data-key="${esc(historyKey(s))}"><span class="history-grip" title="拖动排序" aria-hidden="true">${GRIP}</span><span class="history-cli" title="${esc(s.cli.name)}"><img class="provider-icon" src="${esc(s.cli.icon)}" alt="${esc(s.cli.name)}"></span><div class="history-info"><b>${esc(s.title || s.sessionId)}</b><small><span>${esc(s.profileName)}</span>${s.settings?.model ? `<span>${esc(s.settings.model)}</span>` : ''}<span>${esc(when(s.archivedAt))}</span></small></div><div class="history-actions"><label class="checkbox-label" title="不自动过期"><input type="checkbox" role="switch" data-keep="${esc(historyKey(s))}" ${s.keep ? 'checked' : ''}>保留</label><button class="text-button" data-preview="${esc(historyKey(s))}">预览</button><button class="text-button" data-resume="${esc(historyKey(s))}">恢复</button><button class="text-button danger" data-delete="${esc(historyKey(s))}" ${s.keep ? 'disabled title="已开启保留，请先关闭保留再删除"' : ''}>删除</button></div></div>`;
  // Search: metadata is already in memory so title/account/model matching is instant. Conversation text is searched
  // by the server in bounded batches (newest sessions first) and only adds hits that the metadata did not already match.
  let searchQuery = '', searchToken = 0, searchTimer;
  let bodyHits = new Set(), bodyProgress = new Map();
  const matchRank = s => {
    if (!searchQuery) return 0;
    if ((s.title || '').toLowerCase().includes(searchQuery)) return 0;
    if ([s.profileName, s.settings?.model, s.sessionId, s.cwd].some(v => String(v || '').toLowerCase().includes(searchQuery))) return 1;
    return bodyHits.has(historyKey(s)) ? 2 : -1;
  };
  function renderHistory() {
    const rank = new Map(historyOrder().map((key, i) => [key, i]));
    // Newest closed first. Rows the user has dragged keep their manual order, but never push newly closed rows below them.
    const byTime = (x, y) => new Date(y.archivedAt) - new Date(x.archivedAt);
    const manual = (x, y) => {
      const a = rank.get(historyKey(x)), b = rank.get(historyKey(y));
      if (a === undefined && b === undefined) return byTime(x, y);
      if (a === undefined) return -1; if (b === undefined) return 1;
      return a - b;
    };
    const ranks = new Map(historyItems.map(s => [historyKey(s), matchRank(s)]));
    const sorted = historyItems.filter(s => ranks.get(historyKey(s)) >= 0).sort((x, y) => ranks.get(historyKey(x)) - ranks.get(historyKey(y)) || (searchQuery ? byTime(x, y) : manual(x, y)));
    const kept = sorted.filter(s => s.keep), recent = sorted.filter(s => !s.keep);
    $('#history-list').classList.toggle('is-searching', !!searchQuery);
    $('#history-count').textContent = historyItems.length ? (searchQuery ? `匹配 ${sorted.length} / ${historyItems.length}` : `共 ${historyItems.length} 个已关闭会话`) : '';
    $('#history-status').classList.toggle('hidden', !!sorted.length);
    $('#history-status').innerHTML = sorted.length ? '' : historyItems.length ? '没有匹配的历史会话' : '暂无历史会话<br><small>关闭的会话会保留在这里，可预览、恢复或删除</small>';
    renderSearchNote();
    // Zones with no rows disappear; the recent title is only needed to tell it apart from the pinned zone above.
    $('#history-keep-section').classList.toggle('hidden', !kept.length);
    $('#history-recent-section').classList.toggle('hidden', !recent.length);
    $('#history-recent-title').classList.toggle('hidden', !kept.length);
    $('#history-keep-count').textContent = kept.length; $('#history-recent-count').textContent = recent.length;
    $('#history-keep-list').innerHTML = kept.map(historyRow).join('');
    $('#history-recent-list').innerHTML = recent.map(historyRow).join('');
  }
  function renderSearchNote() {
    const note = $('#history-search-note'), pending = [...bodyProgress.values()].some(p => p.pending);
    const remaining = [...bodyProgress.values()].reduce((n, p) => n + Math.max(0, p.total - p.scanned), 0);
    const total = [...bodyProgress.values()].reduce((n, p) => n + p.total, 0);
    note.classList.toggle('hidden', !searchQuery || searchQuery.length < 2 || (!pending && !remaining));
    if (pending) note.textContent = '正在检索对话内容…';
    else if (remaining) note.innerHTML = `对话内容仅检索了最近 ${total - remaining} / ${total} 个会话 <button type="button" class="text-button" id="history-search-more">继续检索更早的</button>`;
  }
  async function searchBodies(more = false) {
    const token = ++searchToken, query = searchQuery;
    if (query.length < 2) { bodyHits = new Set(); bodyProgress = new Map(); renderHistory(); return; }
    if (!more) { bodyHits = new Set(); bodyProgress = new Map(); }
    const targets = state.instances.filter(p => !p.archived && (!more || (bodyProgress.get(p.id)?.scanned ?? 0) < (bodyProgress.get(p.id)?.total ?? 0)));
    targets.forEach(p => bodyProgress.set(p.id, { scanned: bodyProgress.get(p.id)?.scanned ?? 0, total: bodyProgress.get(p.id)?.total ?? 0, pending: true }));
    renderHistory();
    await Promise.all(targets.map(async p => {
      const skip = bodyProgress.get(p.id).scanned;
      try {
        const data = await api(`/api/instances/${p.id}/history-search?q=${encodeURIComponent(query)}&skip=${skip}`);
        if (token !== searchToken) return;
        data.keys.forEach(sessionId => bodyHits.add(`${p.id}:${sessionId}`));
        bodyProgress.set(p.id, { scanned: data.scanned, total: data.total });
      } catch { if (token === searchToken) bodyProgress.set(p.id, { scanned: 0, total: 0 }); }
    }));
    if (token === searchToken) renderHistory();
  }
  $('#history-search').addEventListener('input', event => {
    searchQuery = event.target.value.trim().toLowerCase();
    searchToken++; clearTimeout(searchTimer);
    if (searchQuery.length < 2) { bodyHits = new Set(); bodyProgress = new Map(); }
    renderHistory();
    // Wait for a pause in typing before asking the server to read conversation text.
    if (searchQuery.length >= 2) searchTimer = setTimeout(() => void searchBodies(), 300);
  });
  $('#history-search-note').addEventListener('click', event => { if (event.target.closest('#history-search-more')) void searchBodies(true); });
  function saveHistoryZoneOrder(zoneKeys) {
    if (searchQuery) return renderHistory();
    // Keep each zone's relative order inside the single stored list; other zone's keys keep their positions.
    const zone = new Set(zoneKeys), rest = historyOrder().filter(key => !zone.has(key));
    rememberBrowserPreference('history-order', JSON.stringify([...zoneKeys, ...rest]));
    renderHistory();
  }
  bindSortable('#history-keep-list', '.history-row', saveHistoryZoneOrder, { handle: '.history-grip', idOf: row => row.dataset.key });
  bindSortable('#history-recent-list', '.history-row', saveHistoryZoneOrder, { handle: '.history-grip', idOf: row => row.dataset.key });
  const historyEntry = key => historyItems.find(s => historyKey(s) === key);
  async function openHistory() {
    const isCurrent = historyScope.latest('list');
    const profiles = state.instances.filter(p => !p.archived);
    $('#history-modal').classList.remove('hidden'); $('#history-error').classList.add('hidden');
    searchQuery = ''; searchToken++; clearTimeout(searchTimer); bodyHits = new Set(); bodyProgress = new Map(); $('#history-search').value = '';
    historyItems = []; ['#history-keep-section', '#history-recent-section'].forEach(id => $(id).classList.add('hidden'));
    $('#history-status').classList.remove('hidden'); $('#history-status').textContent = '加载中…'; $('#history-count').textContent = '';
    try {
      const lists = await Promise.all(profiles.map(p => api(`/api/instances/${p.id}/history`).then(data => data.sessions.map(s => ({ ...s, profileId: p.id, profileName: p.name, cli: providerFor(p) })), () => [])));
      if (!isCurrent() || $('#history-modal').classList.contains('hidden')) return;
      historyItems = lists.flat();
      renderHistory();
      if (searchQuery.length >= 2) void searchBodies();
    } catch (e) { if (!isCurrent() || $('#history-modal').classList.contains('hidden')) return; $('#history-status').classList.add('hidden'); $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
  }
  // Rows are re-rendered on every change (keep toggle, reorder), so actions are delegated from the stable list container.
  $('#history-list').addEventListener('click', async event => {
    const button = event.target.closest('button[data-preview], button[data-resume], button[data-delete]');
    if (!button || button.disabled) return;
    if (button.dataset.preview) { const entry = historyEntry(button.dataset.preview); if (entry) openHistoryPreview(entry.profileId, entry.sessionId); return; }
    if (button.dataset.delete) { const entry = historyEntry(button.dataset.delete); if (entry && !entry.keep) showDeleteSession(entry.profileId, entry); return; }
    const entry = historyEntry(button.dataset.resume); if (!entry) return;
    const isCurrent = historyScope.capture(); button.disabled = true;
    try {
      await restoreArchivedSession(entry.profileId, entry.sessionId);
      if (isCurrent()) { historyScope.invalidate(); $('#history-modal').classList.add('hidden'); }
    } catch (e) { if (!isCurrent()) return; $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
    finally { button.disabled = false; }
  });
  $('#history-list').addEventListener('change', async event => {
    const input = event.target.closest('input[data-keep]'), entry = input && historyEntry(input.dataset.keep);
    if (!entry) return;
    // Move the row to its new zone right away; the request only decides whether to roll it back.
    entry.keep = input.checked; renderHistory();
    try { await api(`/api/instances/${entry.profileId}/history`, 'PATCH', { sessionId: entry.sessionId, keep: entry.keep }); }
    catch (e) { entry.keep = !entry.keep; renderHistory(); toast(e); }
  });
  $('#history-export').onclick = async () => {
    const button = $('#history-export'); button.disabled = true;
    try {
      // Every open session and every history session, not only the history list shown here.
      const profiles = [];
      for (const p of state.instances.filter(x => !x.archived)) {
        const data = await api(`/api/instances/${p.id}/export-sessions`);
        if (data.sessions.length) profiles.push(data);
      }
      if (!profiles.length) return toast('没有可导出的会话');
      const bundle = { app: 'Fox CLI', kind: 'sessions', exportedAt: new Date().toISOString(), profiles };
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = `Fox-CLI-sessions-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast(`已导出 ${profiles.reduce((n, p) => n + p.sessions.length, 0)} 个会话`);
    } catch (e) { toast(e); } finally { button.disabled = false; }
  };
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
      ? '全局附件、外部工作目录及全部文件、所属配置、登录信息及其他会话。'
      : cleanFiles
        ? '全局附件、所属配置、登录信息及其他会话。'
        : '全局附件、此会话的目录及全部文件、所属配置、登录信息及其他会话。';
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
  $('#history-close').onclick = () => { historyScope.invalidate(); $('#history-modal').classList.add('hidden'); };
  $('#delete-chat').onclick = openHistory;
  $('#trash-clean').onclick = async () => {
    const button = $('#trash-clean'); button.disabled = true;
    try {
      const preview = await api('/api/history-clear-unkept');
      let historyResult = null;
      if (preview.archived) {
        const keptNote = preview.kept ? `<p>${preview.kept} 条已开启“保留”的历史会话会保留。</p>` : '';
        if (!await confirmAction({
          title: '清理未保留的历史会话', danger: true, confirmLabel: '永久删除',
          body: `<p>将永久删除 ${preview.archived} 条未保留的历史会话及聊天记录。附件独立保留。</p>${keptNote}<p>没有其他会话引用时，同时删除本项目会话目录；导入及外部目录保留。</p>`
        })) return;
        historyResult = await api('/api/history-clear-unkept', 'POST', {});
      }
      const total = await runCleanup(await enabledCleanupKinds());
      const size = total.bytes >= 1048576 ? `${(total.bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(total.bytes / 1024)} KB`;
      const historySummary = historyResult ? `已删除历史 ${historyResult.deleted} 条（跳过 ${historyResult.skipped}，失败 ${historyResult.failed}）` : '';
      const cleanupSummary = total.cleaned ? `已清理 ${total.cleaned} 项${total.bytes ? '，释放 ' + size : ''}` : '';
      const summary = [historySummary, cleanupSummary].filter(Boolean).join(' · ');
      toast(summary || '没有可清理的历史或垃圾');
      if (historyResult?.pendingNative) toast(`CLI 会话资源待回收 ${historyResult.pendingNative}`);
      if (total.errors.length) toast(`部分清理失败：${total.errors[0]}`);
      if (!$('#history-modal').classList.contains('hidden')) await openHistory();
    } catch (error) {
      toast(error);
    } finally { button.disabled = false; }
  };
  $('#delete-session-cancel').onclick = () => $('#delete-session-modal').classList.add('hidden');
  $('#delete-session-confirm').onclick = async () => {
    const target = { ...deleteTarget }, activity = activityFor(`${deleteTarget.profileId}:${deleteTarget.sessionId}`);
    if (activity.busy) return; activity.busy = true; $('#delete-session-confirm').disabled = true;
    const profile = state.instances.find(item => item.id === target.profileId);
    const previousSessionId = previousAfterDeletion(profile?.conversations || [], target.sessionId, 'sessionId');
    let selectNext = false;
    try {
      const result = await api(`/api/instances/${target.profileId}/delete-session`, 'POST', { sessionId: target.sessionId, cleanWorkspace: !$('#cleanup-workspace').disabled && $('#cleanup-workspace').checked });
      invalidateSession(target.profileId, target.sessionId);
      clearChatWork(target.profileId, target.sessionId);
      releaseActivity(`${target.profileId}:${target.sessionId}`);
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
  return { archiveSessionTab };
}
