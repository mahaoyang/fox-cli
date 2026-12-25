import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';
import { rememberSwitch, switchPreference } from '../settings/form-defaults.js';
import { bindSortable } from '../../ui/sortable.js';
import { switchSettled } from '../../ui/motion.js';
import { reconcileProfiles } from '../../core/profile-state.js';
import { initHistoryPreview } from './preview.js';
import { logicalKey } from '../navigation/tab-layout.js';
import { $, esc, toast, confirmAction, downloadJson } from '../../ui/dom.js';
import { createViewScope } from '../../core/view-scope.js';
import { api } from '../../core/api.js';
import { providerFor } from '../../../shared/policies/providers.js';
import { enabledCleanupKinds, runCleanup } from '../settings/cleanup.js';

export function createHistoryController({ tabLayout, openSessionTab, state, conversationScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession = () => {}, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, releaseActivity, clearChatWork }) {
  // History spans all profiles. Switching to a restored profile must not invalidate the dialog.
  const historyModal = $('#history-modal');
  const historyVisible = () => !historyModal.classList.contains('hidden');
  const historyScope = createViewScope(historyVisible);
  // Restoring keeps the dialog open for more; typing continues in the restored session once it closes.
  let resumed = false;
  function closeHistory() {
    historyScope.invalidate();
    searchToken++;
    clearTimeout(searchTimer);
    historyModal.classList.add('hidden');
    if (resumed) { resumed = false; focusPromptInput(); }
  }
  async function archiveSessionTab(profileId, sessionId) {
    const profile = state.instances.find(row => row.id === profileId);
    const entry = profile?.conversations?.find(row => row.sessionId === sessionId);
    if (!entry) return;
    const key = logicalKey(profileId, entry);
    const active = () => state.selected === profileId && profile.sessionId === sessionId;
    const foreground = active();
    if (foreground) {
      if (state.busy) return toast('请先停止当前任务');
      const current = conversationScope.capture();
      saveDraft(); persistChatWork();
      if (!await resources.flush(`${profileId}:${sessionId}`)) return toast('保存中...');
      if (!current()) return;
      state.queueMayContinue = false;
    } else if (activityFor(`${profileId}:${sessionId}`).busy || profile.activeSessionIds?.includes(sessionId)) {
      return toast('该会话正在回复，请先停止');
    }
    try {
      const result = await api(`/api/instances/${profileId}/archive-session`, 'POST', { sessionId });
      releaseActivity(`${profileId}:${sessionId}`);
      profile.conversations = profile.conversations.filter(row => row.sessionId !== sessionId);
      const { neighbor, before } = tabLayout.close(key);
      if (!active()) {
        if (profile.sessionId === sessionId) profile.sessionId = result.sessionId;
        renderSessions();
        return;
      }
      conversationScope.invalidate();
      if (neighbor && neighbor.profile.id !== profileId) {
        profile.sessionId = null; // Don't cache the closed transcript under the fallback.
        openSessionTab(neighbor.profile.id, neighbor.session.sessionId);
        profile.sessionId = result.sessionId;
      } else {
        profile.sessionId = neighbor?.session.sessionId || null;
        state.messages = []; setConfigOptions([]); setContextUsage(null);
        rememberActiveTab(); renderSessions(); renderMessages();
        if (profile.sessionId) await loadSession(profile.sessionId);
      }
      toast('会话已关闭', { label: '撤销', run: () => restoreArchivedSession(profileId, sessionId, { before }) });
    } catch (e) { toast(e); }
  }
  async function restoreArchivedSession(profileId, sessionId, { stillOpen = () => true, before } = {}) {
    const isCurrent = conversationScope.latest('resume');
    const entry = await api(`/api/instances/${profileId}/resume-session`, 'POST', { sessionId, historyPage: true });
    const key = historyKey({ profileId, sessionId });
    if (historyEntry(key)) {
      historyItems = historyItems.filter(row => historyKey(row) !== key);
      renderHistory();
    }
    resources.accept(`${profileId}:${entry.sessionId}`, entry.workState || {});
    const snapshot = await api('/api/state');
    state.instances = reconcileProfiles(state.instances, snapshot.instances);
    const restored = state.instances.find(p => p.id === profileId)?.conversations?.find(row => row.sessionId === entry.sessionId);
    if (restored) tabLayout.open(logicalKey(profileId, restored), before);
    if (!isCurrent() || !stillOpen()) { renderSessions(); return; }
    if (profileId !== state.selected) { openSessionTab(profileId, entry.sessionId); return; }
    await loadSession(entry.sessionId, { connect: false, onHistoryReady: focusPromptInput });
  }
  const openHistoryPreview = initHistoryPreview();
  let deleteTarget;
  // Manual order of history rows is a browser preference (like tab order); rows without a stored rank fall back to newest-closed first.
  const historyKey = s => `${s.profileId}:${s.sessionId}`;
  const historyOrder = () => { try { const value = JSON.parse(browserPreference('history-order', '[]')); return Array.isArray(value) ? value : []; } catch { return []; } };
  const when = value => { const d = new Date(value); return Number.isNaN(+d) ? '' : d.toLocaleString(undefined, { hour12: false }); };
  let historyItems = [];
  const historyRow = s => `<div class="history-row${s.keep ? ' is-keep' : ''}" data-key="${esc(historyKey(s))}"><span class="history-cli" title="${esc(s.cli.name)}"><img class="provider-icon" src="${esc(s.cli.icon)}" alt="${esc(s.cli.name)}"></span><div class="history-info"${searchQuery ? '' : ' title="拖动排序"'}><b>${esc(s.title || s.sessionId)}</b><small><span>${esc(s.profileName)}</span>${s.settings?.model ? `<span>${esc(s.settings.model)}</span>` : ''}<span>${esc(when(s.archivedAt))}</span></small></div><div class="history-actions"><label class="checkbox-label" title="不自动过期"><input type="checkbox" role="switch" data-keep="${esc(historyKey(s))}" ${s.keep ? 'checked' : ''}>保留</label><button class="text-button" data-preview="${esc(historyKey(s))}">预览</button><button class="text-button" data-resume="${esc(historyKey(s))}">恢复</button><button class="text-button danger" data-delete="${esc(historyKey(s))}" ${s.keep ? 'disabled title="已开启保留，请先关闭保留再删除"' : ''}>删除</button></div></div>`;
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
  // Unchanged rows keep their DOM, so removing one neither redraws nor flashes the others.
  const rowSource = new WeakMap();
  function renderRows(list, sessions) {
    const existing = new Map([...list.children].map(node => [node.dataset.key, node]));
    const nodes = sessions.map(session => {
      const html = historyRow(session), node = existing.get(historyKey(session));
      if (node && rowSource.get(node) === html) {
        // Controls hold live state that the markup does not show.
        node.querySelector('[data-keep]').checked = !!session.keep;
        return node;
      }
      const template = document.createElement('template');
      template.innerHTML = html;
      const fresh = template.content.firstElementChild;
      rowSource.set(fresh, html);
      return fresh;
    });
    const wanted = new Set(nodes);
    for (const node of [...list.children]) if (!wanted.has(node)) node.remove();
    nodes.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
  }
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
    renderRows($('#history-keep-list'), kept);
    renderRows($('#history-recent-list'), recent);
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
  // Search results are ranked by match, so they cannot be dragged.
  for (const list of ['#history-keep-list', '#history-recent-list']) bindSortable(list, '.history-row', saveHistoryZoneOrder, { filter: '.history-actions, .is-searching .history-row' });
  const historyEntry = key => historyItems.find(s => historyKey(s) === key);
  async function openHistory() {
    const profiles = state.instances.filter(p => !p.archived);
    historyModal.classList.remove('hidden'); $('#history-error').classList.add('hidden');
    const isCurrent = historyScope.latest('list');
    searchQuery = ''; searchToken++; clearTimeout(searchTimer); bodyHits = new Set(); bodyProgress = new Map(); $('#history-search').value = '';
    historyItems = []; ['#history-keep-section', '#history-recent-section'].forEach(id => $(id).classList.add('hidden'));
    $('#history-status').classList.remove('hidden'); $('#history-status').textContent = '加载中…'; $('#history-count').textContent = '';
    try {
      const lists = await Promise.all(profiles.map(p => api(`/api/instances/${p.id}/history`).then(data => data.sessions.map(s => ({ ...s, profileId: p.id, profileName: p.name, cli: providerFor(p) })), () => [])));
      if (!isCurrent()) return;
      historyItems = lists.flat();
      renderHistory();
      if (searchQuery.length >= 2) void searchBodies();
    } catch (e) { if (!isCurrent()) return; $('#history-status').classList.add('hidden'); $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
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
      await restoreArchivedSession(entry.profileId, entry.sessionId, { stillOpen: isCurrent });
      if (isCurrent()) resumed = true;
    } catch (e) { if (!isCurrent()) return; $('#history-error').textContent = e.message; $('#history-error').classList.remove('hidden'); }
    finally { button.disabled = false; }
  });
  $('#history-list').addEventListener('change', async event => {
    const input = event.target.closest('input[data-keep]'), entry = input && historyEntry(input.dataset.keep);
    if (!entry) return;
    // The row moves to its new zone once the switch has slid over; the request only decides whether to roll it back.
    entry.keep = input.checked;
    void switchSettled(input).then(renderHistory);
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
      downloadJson(`Fox-CLI-sessions-${new Date().toISOString().slice(0, 10)}.json`, bundle);
      toast(`已导出 ${profiles.reduce((n, p) => n + p.sessions.length, 0)} 个会话`);
    } catch (e) { toast(e); } finally { button.disabled = false; }
  };
  $('#history-sync').onclick = async () => {
    const button = $('#history-sync'), profileId = state.selected, isCurrent = historyScope.capture(); button.disabled = true;
    try {
      await api(`/api/instances/${profileId}/history-sync`, 'POST', {});
      if (isCurrent()) await openHistory();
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
  $('#history-close').onclick = closeHistory;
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
      if (historyVisible()) await openHistory();
    } catch (error) {
      toast(error);
    } finally { button.disabled = false; }
  };
  $('#delete-session-cancel').onclick = () => $('#delete-session-modal').classList.add('hidden');
  $('#delete-session-confirm').onclick = async () => {
    const target = { ...deleteTarget }, activity = activityFor(`${deleteTarget.profileId}:${deleteTarget.sessionId}`);
    if (activity.busy) return; activity.busy = true; $('#delete-session-confirm').disabled = true;
    try {
      const result = await api(`/api/instances/${target.profileId}/delete-session`, 'POST', { sessionId: target.sessionId, cleanWorkspace: !$('#cleanup-workspace').disabled && $('#cleanup-workspace').checked });
      invalidateSession(target.profileId, target.sessionId);
      clearChatWork(target.profileId, target.sessionId);
      releaseActivity(`${target.profileId}:${target.sessionId}`);
      // History contains archived records only. Deleting one cannot navigate open tabs.
      $('#delete-session-modal').classList.add('hidden'); if (result.warning && state.selected === target.profileId) toast(result.warning);
      activity.busy = false;
      if (historyVisible()) await openHistory();
    } catch (e) { $('#delete-session-error').textContent = e.message; $('#delete-session-error').classList.remove('hidden'); }
    finally { activity.busy = false; $('#delete-session-confirm').disabled = false; }
  };

  $('#cleanup-workspace').onchange = () => { rememberSwitch('cleanup-workspace', $('#cleanup-workspace').checked); renderDeleteSessionScope(); };
  return { archiveSessionTab };
}
