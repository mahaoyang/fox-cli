import { bindAutoCompact } from './features/composer/auto-compact.js';
import { compactionText } from '../shared/policies/compaction.js';
import { createComposerDefaults } from './features/composer/defaults.js';
import { createQueueView } from './features/composer/queue-view.js';
import { createModelsController } from './features/models/controller.js';
import { createQueueClient } from './core/queue-client.js';
import { createProfilesController } from './features/profiles/controller.js';
import { createHistoryController } from './features/history/controller.js';
import { reconcileProfiles } from './modules/profile-state.js';
import { createViewScope } from './modules/view-scope.js';
import { finishCompactionActivity, acceptTaskActivity, createSessionActivity, restoreRunningTask } from './modules/session-activity.js';
import { runCompaction } from './modules/compaction.js';
import { bindLocalPaths } from './modules/local-paths.js';
import { readContextUpdate, readContextResult, contextTooltip } from '../shared/policies/context-usage/index.js';
import { profileRow, sessionRow } from './modules/navigation-view.js';
import { initTooltips } from './modules/hover-cards.js';
import { composerWorkSettings, sessionImageResize, sessionCreationSettings } from '../shared/policies/settings.js';
import { settingSwitches } from './modules/setting-schema.js';
import { codexLimits, codexRemaining } from './modules/codex-usage.js';
import { beginConnection, connectionStatus } from './modules/connection-state.js';
import { configureNotifications, syncNotificationScope } from './modules/notifications.js';
import { storeProfileUsage } from './modules/profile-quota.js';
import { chooseTransferTarget } from './modules/session-transfer.js';
import { modelChoices as configModelChoices } from '../shared/policies/config-options.js';
import { effortNames, effortChoices, effortOption } from '../shared/policies/reasoning.js';
import { cliCommands, initSlashSearch } from './modules/slash-commands.js';
import { initPromptEditor } from './modules/prompt-editor.js';
import { initPromptFiles } from './modules/prompt-files.js';
import { initSessionRename } from './modules/session-ui.js';
import { loadingRegion } from './modules/loading.js';
import { createResourceState, migrateLegacyWork } from './modules/resource-state.js';
import { providerFor, extensions, updateMetadata, turnCredits } from '../shared/policies/providers.js';
import { resetCountdown, billingResetCountdown } from './modules/usage.js';
import { createConversationView } from './modules/conversation-view.js';
import { bindDirectoryDrop } from './modules/directories.js';
import { initSelects } from './modules/select.js';
import { statusTone, aiMarker } from './modules/indicators.js';
import { createChatStorage } from './modules/chat-storage.js';
import { $, icon, esc, toast, dismissToast, confirmAction } from './modules/ui.js';
import { api } from './modules/api.js';
import { initLayout } from './modules/layout.js';
import { bindSortable } from './modules/sortable.js';
import { initSettings } from './modules/settings.js';
import { initProxy } from './modules/proxy.js';
import { loadFormDefaults, browserPreference, rememberBrowserPreference } from './modules/preferences.js';
import { contentText } from '../shared/policies/content.js';
$('#session-switches').innerHTML = settingSwitches({}, {level:'session', ids:{trustAllTools:'session-trust-tools',autoResize:'session-resize',autoCompact:'session-auto'}, threshold:{id:'session-threshold'}});
initPromptEditor();
const state = { instances: [], selected: null, source: null, messages: [], commands: [], busy: false, replyPending: false, cancelRequested: false, initialized: null, configOptions: [], advertisedCommands: [], modes: [], contextUsage: null, contextDetails: null };
configureNotifications(() => JSON.stringify([
  state.selected, state.instances.find(item => item.id === state.selected)?.sessionId,
  [...document.querySelectorAll('.modal[id]:not(.hidden)')].map(el => el.id),
]), dismissToast);
const notificationObserver = new MutationObserver(syncNotificationScope);
for (const modal of document.querySelectorAll('.modal')) notificationObserver.observe(modal, { attributes: true, attributeFilter: ['class'] });
notificationObserver.observe(document.body, { childList: true });
document.addEventListener('visibilitychange', dismissToast);

const { entries: sessionActivity, activityFor } = createSessionActivity(state, () => queueKey() || `${state.selected}:@new`);
const conversationScope = createViewScope(() => `${state.selected}:${selected()?.sessionId}`);
const historyScope = createViewScope(() => state.selected);
const sessionDialogScope = createViewScope(() => state.selected);
// Keep model changes, context invalidation and queued choices on the same state path.
function setContextUsage(context) {
  state.contextDetails = context;
  state.contextUsage = context?.percentage ?? null;
}
function setConfigOptions(options) {
  const model = state.configOptions.find(o => o.id === 'model')?.currentValue;
  state.configOptions = options || [];
  if (model !== state.configOptions.find(o => o.id === 'model')?.currentValue) setContextUsage(null);
}
const resources = createResourceState({ instances: () => state.instances, report: (message, key) => { activityFor(key).saveError = message; if ((queueKey() || `${state.selected}:@new`) === key) renderSaveStatus(); }, settled: key => { activityFor(key).saveError = ''; if ((queueKey() || `${state.selected}:@new`) === key) renderSaveStatus(); } });
function renderSaveStatus() {
  const el = $('#work-save-status');
  el.textContent = activityFor(queueKey() || `${state.selected}:@new`).saveError || '';
  el.classList.toggle('hidden', !el.textContent);
}
const ACTIVE_TAB_KEY = 'active-tab';
function rememberActiveTab() {
  syncNotificationScope();
  try {
    rememberBrowserPreference(ACTIVE_TAB_KEY, JSON.stringify({ instanceId: state.selected, sessionId: selected()?.sessionId || null }));
  } catch {}
}
function restoreActiveTab() {
  try {
    const saved = JSON.parse(browserPreference(ACTIVE_TAB_KEY) || 'null');
    if (saved && typeof saved === 'object') return saved;
  } catch {}
  return null;
}
function focusPromptInput() {
  requestAnimationFrame(() => {
    const input = $('#prompt-input');
    if (!input || input.disabled || input.closest('.hidden')) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  });
}
function supports(feature) { const methods = extensions(state.initialized); return methods.includes(feature === 'compact' ? 'session/compact' : 'session/context') || methods.includes(feature === 'compact' ? '_kiro/session/compact' : '_kiro/session/context'); }
function selected() { return state.instances.find(x => x.id === state.selected); }
bindLocalPaths({ selected, api, toast });
function renderCancelReply() { const button = $('#cancel-reply'); button.classList.toggle('hidden', !state.replyPending || selected()?.status !== 'running'); button.disabled = state.cancelRequested; button.title = state.cancelRequested ? '正在停止…' : '停止回复'; }
async function cancelReply() {
  const item = selected();
  if (!state.replyPending || state.cancelRequested || !item?.sessionId) return;
  const activity = activityFor(), key = queueKey();
  state.cancelRequested = true; state.queueMayContinue = false;
  for (const message of state.messages) if (message.role === 'tool' && !['completed', 'failed', 'cancelled'].includes(message.status)) message.status = 'cancelled';
  renderMessages(true); renderCancelReply();
  try { await api(`/api/instances/${item.id}/cancel`, 'POST', { sessionId: item.sessionId }); }
  catch (error) { activity.cancelRequested = false; if (queueKey() === key) renderCancelReply(); toast(error, { prefix: '停止失败：', suffix: '' }); }
}
function updateSessionDot() { const item = selected(); const dot = $('.live-dot'); const active = item?.status === 'running' && !!item.sessionId; dot.dataset.state = active ? 'connected' : 'idle'; dot.title = active ? '会话已连接' : '无活动会话'; }
const connecting = new Map();
function updateConnectionGate() {
  const item = selected();
  const failed = connectionStatus(item) === 'error';
  if (failed && $('.chat-panel').classList.contains('chat-fullscreen')) $('#chat-fullscreen').click();
  $('.session-layout').inert = !!failed;
  $('.session-surface').classList.toggle('is-disconnected', !!failed);
  $('.session-connect-overlay').classList.toggle('hidden', !failed);
  $('#start-button').textContent = '重试连接';
}
async function ensureConnected(item) {
  if (!item) return false;
  if (connecting.has(item.id)) return connecting.get(item.id);
  if (item.status === 'running') return true;
  const task = (async () => {
    try {
      item.status = 'connecting';
      if (state.selected === item.id) { $('#connection-error').classList.add('hidden'); render(); }
      const data = await api(`/api/instances/${item.id}/start`, 'POST', { sessionId: item.sessionId || undefined });
      item.status = 'running';
      if (state.selected === item.id) { if (data.init) acceptInit(data.init); if (data.session && data.sessionId === item.sessionId && !hasSessionLoad(item.id)) acceptSession(data.session); else void refreshProfileModels(item); }
      return true;
    } catch (error) {
      item.status = 'error';
      if (state.selected === item.id) {
        $('#connection-error').textContent = /not logged in/i.test(error.message) ? '未登录，请获取登录链接或导入配置。' : error.message;
        $('#connection-error').classList.remove('hidden');
      }
      return false;
    } finally { if (state.selected === item.id) render(); }
  })();
  connecting.set(item.id, task);
  try { return await task; } finally { connecting.delete(item.id); }
}
function setStatus(status) { status = connectionStatus(selected(), status); updateConnectionGate(); $('#cancel-login').classList.toggle('hidden', !(selected()?.loginPending || status === 'login')); $('#login-button').classList.toggle('hidden', !!(selected()?.loginPending || status === 'login')); const chip = $('#status-chip'); chip.dataset.state = statusTone(status); updateSessionDot(); chip.classList.toggle('running', status === 'running'); chip.innerHTML = `<i></i>${status === 'running' ? '已连接' : status === 'connecting' ? '连接中…' : status === 'error' ? '连接失败' : status === 'login' ? '等待授权' : '未连接'}`; const connectButton = $('#connect-button'); connectButton.classList.toggle('hidden', status === 'running' || status === 'login'); connectButton.disabled = status === 'connecting'; connectButton.textContent = status === 'connecting' ? '连接中…' : status === 'error' ? '重试' : '连接'; $('#stop-button').classList.toggle('hidden', status !== 'running'); }
function renderList() {
  for (const item of state.instances) void refreshCredits(false, item);
  $('#instance-list').innerHTML = state.instances.map(item => profileRow(item, item.id === state.selected)).join('');
  document.querySelectorAll('#instance-list .instance-item').forEach(b => b.onclick = () => selectInstance(b.dataset.id));
}
function render() {
  if ($('#credit-usage').dataset.profile !== (state.selected || '')) renderCreditPlaceholder();
  renderList(); const item = selected();
  $('#welcome').classList.toggle('hidden', !!item); $('#workspace').classList.toggle('hidden', !item);
  if (!item) { $('#top-instance').textContent = '选择配置'; return; }
  $('#top-instance').textContent = item.name; $('#instance-title').textContent = item.name;
  $('#cwd-label').textContent = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd; setStatus(item.status);
  $('#proxy-summary').textContent = item.proxyConfigured ? `${item.proxyType} · ${item.proxyEnabled ? '自动连接' : '已暂停 · 禁止直连'}` : '直连';
  $('#login-button').classList.toggle('hidden', !!item.simulation || !!item.loginPending);
  refreshProxyExit(item);
  renderSessions(); renderMessages(); renderUsage(); renderCancelReply();
}
function beginInstanceRename() {
  const item = selected(), heading = $('#instance-title');
  if (!item || heading.querySelector('input')) return;
  heading.classList.add('is-renaming');
  const input = document.createElement('input');
  input.className = 'instance-title-input'; input.type = 'text'; input.maxLength = 48;
  input.value = item.name; input.setAttribute('aria-label', '配置名称');
  heading.replaceChildren(input); input.focus(); input.select();
  let finished = false;
  const finish = async save => {
    if (finished) return;
    finished = true;
    heading.classList.remove('is-renaming');
    const name = input.value.trim();
    if (!save || !name || name === item.name) { render(); return; }
    input.disabled = true;
    try {
      const result = await api(`/api/instances/${item.id}`, 'PATCH', { name });
      const index = state.instances.findIndex(row => row.id === item.id);
      if (index >= 0) state.instances[index] = result.instance;
      render();
    } catch (error) { render(); toast(error); }
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); void finish(true); }
    if (event.key === 'Escape') { event.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => void finish(true));
}
$('#instance-title').title = '双击改名';
$('#instance-title').addEventListener('dblclick', beginInstanceRename);
function renderSessions() {
  syncDraft();
  syncCompressionSettings();
  updateSessionDot();
  const item = selected();
  const entries = item?.conversations || [];
  if (item) $('#cwd-label').textContent = entries.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
  if ($('#active-session-title input')?.dataset.sessionId !== item?.sessionId || !$('#active-session-title input')) $('#active-session-title').textContent = entries.find(c => c.sessionId === item?.sessionId)?.title || '未选择会话';
  $('#session-list').innerHTML = entries.length ? entries.map(session => sessionRow(session, item)).join('') : '<div class="no-sessions">暂无会话</div>';
  document.querySelectorAll('[data-session]').forEach(button => button.onclick = () => loadSession(button.dataset.session).catch(e => toast(e)));
  $('#new-chat').disabled = !item;

  renderUsage();
  $('#open-session-directory').disabled = !item?.sessionId;
  $('#session-directory-shortcut').disabled = !item?.sessionId;
  $('#clear-chat').disabled = !item?.sessionId; $('#transfer-chat').disabled = !item?.sessionId; $('#delete-chat').disabled = !item?.sessionId; $('#history-open').disabled = !item;
  updateConnectionGate(item?.status);
  $('#prompt-input').disabled = !item || item.status === 'error';
  $('#prompt-placeholder').textContent = item?.sessionId ? '输入消息，/ 查看命令' : '输入消息将自动连接并新建会话';
  renderCancelReply();
}
const sessionLoads = new Map();
function hasSessionLoad(profileId) { return [...sessionLoads.keys()].some(key => key.startsWith(`${profileId}:`)); }
function loadSession(sessionId, { connect = true } = {}) {
  const profileId = state.selected;
  const finishConnection = connect ? beginConnection(profileId) : () => {};
  if (connect) setStatus(selected()?.status);
  const key = `${profileId}:${sessionId}`;
  // Re-selecting an in-flight session must activate it again (A → B → A).
  const task = restoreSession(sessionId, connect).catch(error => {
    if (state.selected === profileId && selected()?.sessionId === sessionId) {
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
async function restoreSession(sessionId, connect) {
  persistChatWork();
  conversationScope.invalidate();
  if (!sessionId) {
    state.messages = []; renderMessages();
    if (connect) await ensureConnected(selected());
    return;
  }
  const item = selected(), profileId = item.id;
  const saved = item.conversations?.find(c => c.sessionId === sessionId);
  item.sessionId = sessionId;
  const isCurrent = conversationScope.capture();

  state.messages = [];
  setConfigOptions(saved?.session?.configOptions || []);
  setContextUsage(null);
  renderSessions(); renderMessages(); rememberActiveTab();
  const finishHistoryLoading = conversationView.showHistoryLoading();
  try {
  const entry = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: false });
  if (!isCurrent()) return;
  resources.accept(`${profileId}:${sessionId}`, entry.workState || {});
  selected().sessionId = sessionId; rememberActiveTab(); state.messages = []; if (entry.init) acceptInit(entry.init); acceptSession(entry.session);
  replayHistory(entry.events);
  renderSessions(); renderMessages(); finishHistoryLoading();
  if (!connect) return;
  if (!await ensureConnected(item) || !isCurrent()) return;
  const connected = await api(`/api/instances/${profileId}/select-session`, 'POST', { sessionId, connect: true });
  if (!isCurrent()) return;
  if (connected.init) acceptInit(connected.init);
  state.messages = []; acceptSession(connected.session); replayHistory(connected.events); renderMessages();
  await applyPendingModelOptions();
  if (!state.busy) void drainQueue();
  } finally { finishHistoryLoading(); }
}
function selectInstance(id) {
  conversationScope.invalidate();
  historyScope.invalidate();
  $('#connection-error').classList.add('hidden');
  persistChatWork();
  const previousId = state.selected;
  if (state.source) state.source.close();
  if (previousId && previousId !== id) void api('/api/release', 'POST', { id: previousId }).catch(() => {});
  state.selected = id; state.messages = []; state.commands = []; state.modes = []; state.advertisedCommands = []; slashSearch.close(); state.initialized = null; setConfigOptions([]); setContextUsage(null);
  renderCreditPlaceholder(); renderUsage();
  rememberActiveTab(); resetLogin(); const item = selected(); if (item) { connectEvents(item); refreshCredits(); loadSession(item.sessionId).catch(e => toast(e)); } render();
}
async function refreshProfileModels(item) {
  void refreshCliDefault(item);
  if (item?.simulation || item.status !== 'running' || item.sessionId) return;
  try { const data = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(item.settings.model || '')}`); if (state.selected === item.id && !item.sessionId) { if (data.configOptions?.some(o => o.id === 'model' && o.options?.length)) { setConfigOptions(data.configOptions); rebuildCommands(); if (!$('#model-modal').classList.contains('hidden')) openModels(); } } } catch {}
}
function connectEvents(item) {
  const src = new EventSource(`/api/events/${item.id}`); state.source = src;
  const onEvent = (name, handler) => src.addEventListener(name, event => {
    if (state.source === src && state.selected === item.id) handler(event);
  });
  onEvent('session-defaults', e => composerDefaults.accept(item, JSON.parse(e.data)));
  onEvent('queue', e => acceptQueueSnapshot(item, JSON.parse(e.data)));
  onEvent('queue-attention', e => { const data = JSON.parse(e.data); activityFor(`${item.id}:${data.sessionId}`).queueAttention = data.message; if (data.sessionId === item.sessionId) renderQueue(); });
  onEvent('session-created', e => { const data = JSON.parse(e.data); applyCreatedSession(item, data, item.sessionId === data.previousSessionId); });
  onEvent('task', e => acceptTaskSnapshot(item, JSON.parse(e.data)));
  onEvent('activity', e => {
    const { sessionId, running } = JSON.parse(e.data);
    item.activeSessionIds = (item.activeSessionIds || []).filter(id => id !== sessionId);
    if (running) item.activeSessionIds.push(sessionId);
    const activity = activityFor(`${item.id}:${sessionId}`);
    if (!activity.localRequest) { activity.busy = running; activity.replyPending = running; }
    if (state.selected === item.id) { renderSessions(); if (item.sessionId === sessionId) renderMessages(); }
  });
  onEvent('ready', e => { const data = JSON.parse(e.data); if (state.selected !== item.id) return; if (data.settings) composerDefaults.accept(item, { settings: data.settings, settingsSource: data.settingsSource }); item.status = data.status;
    for (const [key, activity] of sessionActivity) if (key.startsWith(`${item.id}:`)) { activity.serverTask = null; activity.queueDraining = false; activity.queueMayContinue = false; if (!activity.localRequest) { activity.busy = false; activity.replyPending = false; activity.compacting = false; } }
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
    const data = JSON.parse(e.data); item.status = data.status; if ('loginPending' in data) item.loginPending = data.loginPending; if (data.status === 'stopped') { renderCreditPlaceholder(); setContextUsage(null); state.replyPending = false; state.busy = false; renderCancelReply(); } if (state.selected === item.id) rememberActiveTab(); renderSessions();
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
  onEvent('login', e => showLogin(JSON.parse(e.data)));
  onEvent('login-exit', e => { const d = JSON.parse(e.data); item.loginPending = false; resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
  onEvent('model-options', e => { if (state.selected === item.id && !item.sessionId) { setConfigOptions(JSON.parse(e.data).configOptions || []); rebuildCommands(); if (!$('#model-modal').classList.contains('hidden')) openModels(); } });
  onEvent('acp-update', e => handleUpdate(JSON.parse(e.data)));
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
function rebuildCommands() {
  state.commands = cliCommands({ provider: selected()?.provider, compact: supports('compact'), modes: state.modes, advertised: state.advertisedCommands });
  renderCommands(); slashSearch.refresh(); renderUsage();
}
function acceptInit(init) {
  state.initialized = init; refreshCredits();
  $('#chat-caption').textContent = init.agentInfo?.name || 'CLI Agent'; rebuildCommands();
}
function acceptSession(session) {
  setContextUsage(null); renderUsage();
  setConfigOptions(session?.configOptions || []);
  const entry = selected()?.conversations?.find(c => c.sessionId === selected()?.sessionId);
  if (entry && session) entry.session = session;
  state.advertisedCommands = [];
  state.modes = session?.modes?.availableModes || []; rebuildCommands();
  $('#model-modal').classList.add('hidden'); refreshContext();
}
// Session options come from ACP and omit the CLI default; the profile catalog (--list-models) knows it.
const cliDefaultModels = new Map();
function modelChoices() {
  const defaultModel = cliDefaultModels.get(state.selected);
  return configModelChoices(state.configOptions).map(o => defaultModel && o.isDefault === undefined && o.value === defaultModel ? { ...o, isDefault: true } : o);
}
async function refreshCliDefault(item) {
  if (!item || item.simulation || item.provider === 'codex' || item.status !== 'running') return;
  try {
    const data = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(item.settings.model || '')}`);
    const value = configModelChoices(data.configOptions || []).find(o => o.isDefault === true)?.value;
    if (!value || cliDefaultModels.get(item.id) === value) return;
    cliDefaultModels.set(item.id, value);
    if (state.selected === item.id && !$('#model-modal').classList.contains('hidden')) openModels();
  } catch {}
}
function renderCreditPlaceholder() {
  const codex = selected()?.provider === 'codex';
  const cached = creditRefreshes.get(state.selected);
  const button = $('#credit-usage');
  button.dataset.profile = state.selected || '';
  button.dataset.provider = codex ? 'codex' : 'kiro';
  if (cached?.html) button.innerHTML = cached.html;
  else if (codex) renderCodexCredit(button);
  else button.textContent = cached?.text || (selected() ? '积分 —' : '—');
  $('#credit-usage').title = codex ? '刷新额度' : selected() ? '刷新积分' : '选择配置后显示用量';
}
const composerDefaults = createComposerDefaults({ state, selected, resources, render: () => { syncCompressionSettings(); renderUsage(); } });
const { modelRate, pendingModelOptions, applyPendingModelOptions, openModels, changeModel } = createModelsController({ state, selected, resources, queueKey, activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, ensureSession, rememberDefaults: composerDefaults.remember });
function handleUpdate(packet) {
  if (packet.sessionId && packet.sessionId !== selected()?.sessionId) return;
  const u = packet.update || packet; const kind = u.sessionUpdate;
  const context = readContextUpdate(u, { provider: selected()?.provider, model: state.configOptions.find(o => o.id === 'model')?.currentValue });
  if (context !== undefined && !packet.historyOnly) {
    setContextUsage(context); renderUsage();
  }
  if (kind === 'available_commands_update' && !packet.historyOnly) { state.advertisedCommands = u.availableCommands || []; rebuildCommands(); }
  if (kind === 'config_option_update' && !conversationView.isReplayingHistory) { setConfigOptions(u.configOptions || []); const entry = selected()?.conversations?.find(c => c.sessionId === selected()?.sessionId); if (entry) entry.session = { ...entry.session, configOptions: state.configOptions }; rebuildCommands(); if (!$('#model-modal').classList.contains('hidden') && !state.busy) openModels(); }
  if (kind === 'fox_compaction') {
    if (!conversationView.isReplayingHistory) finishCompactionActivity(activityFor());
    state.messages.push({ role: 'status', text: compactionText(u) });
    scheduleMessageRender();
  }
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const role = kind === 'agent_thought_chunk' ? 'thought' : 'assistant', text = contentText(u.content);
    let last = u.messageId ? state.messages.find(m => m.role === role && m.messageId === u.messageId && m.historyOrigin === packet.historyOrigin) : state.messages.at(-1);
    if (!last || last.role !== role || last.historyOrigin !== packet.historyOrigin || (!u.messageId && last.final)) { last = { role, text: '', ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin, historyOnly: true } : {}), ...(u.messageId ? { messageId: u.messageId } : {}) }; state.messages.push(last); }
    last.text = u.replace ? text : last.text + text; scheduleMessageRender();
  }
  if (kind === 'session_info_update' && updateMetadata(u).kind === 'message_completed') {
    const message = state.messages.find(m => m.messageId === updateMetadata(u).messageId && m.historyOrigin === packet.historyOrigin); if (message) message.final = true;
  }
  if (kind === 'user_message_chunk') { const text = contentText(packet.historyText ?? u.content); if (text && !(state.messages.at(-1)?.role === 'user' && state.messages.at(-1)?.text === text && state.messages.at(-1)?.historyOrigin === packet.historyOrigin)) { state.messages.push({ role: 'user', text, ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin } : {}) }); scheduleMessageRender(); } }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    let card = state.messages.find(m => m.role === 'tool' && m.toolCallId === u.toolCallId && m.historyOrigin === packet.historyOrigin);
    if (!card) { card = { role: 'tool', title: '工具调用', status: 'pending', toolCallId: u.toolCallId, ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin } : {}) }; state.messages.push(card); }
    if (u.title || u.kind) card.title = u.title || u.kind;
    if (u.status) card.status = u.status;
    if (u.outputDelta !== undefined) card.output = (card.output || '') + u.outputDelta;
    else if (u.content !== undefined) card.output = contentText(u.content);
    else if (u.rawOutput !== undefined) card.output = contentText(u.rawOutput);
    if (u.rawInput !== undefined) card.input = contentText(u.rawInput);
    scheduleMessageRender();
  }
  if (kind === 'session_info_update' && updateMetadata(u).kind === 'turn_completion') { const last = [...state.messages].reverse().find(m => m.role === 'assistant'); if (last) { last.final = true; const credits = turnCredits(u); if (credits !== undefined) last.credits = credits; } scheduleMessageRender(); }
}
function renderUsage() {
  $('#composer-defaults').disabled = !selected();
  const hasSession = !!selected()?.sessionId;
  const option = state.configOptions.find(o => o.id === 'model');
  const pending = pendingModelOptions();
  const value = pending?.model || (hasSession ? option?.currentValue : selected()?.settings?.model || option?.currentValue);
  const model = modelChoices().find(o => o.value === value);
  const modelName = model?.name || value || '模型待确认';
  const modelLabel = selected()?.provider === 'codex' ? modelName.replace(/^gpt-/i, '') : modelName;
  $('#current-model').textContent = `${modelLabel}${value ? ` · ${modelRate(model)}` : ''}`;
  $('#current-model').title = value ? `${value}${selected()?.provider === 'codex' ? ` · 价格估算 ${modelRate(model)}` : ` · 积分倍率 ${modelRate(model)}`} · ${pending?.model ? '待当前任务结束后生效' : '点击切换模型'}` : '切换模型';
  const depth = effortOption(state.configOptions);
  $('#current-effort').classList.toggle('hidden', !effortChoices(depth).length || !!(pending?.model && pending.model !== option?.currentValue));
  $('#current-model').classList.toggle('setting-pending', !!pending?.model && pending.model !== option?.currentValue);
  $('#current-effort').classList.toggle('setting-pending', !!pending?.effort && pending.effort !== depth?.currentValue);
  const depthValue = pending?.effort || (hasSession ? depth?.currentValue : selected()?.settings?.reasoningEffort || depth?.currentValue);
  $('#current-effort').textContent = `· ${effortNames[depthValue] || (depthValue && depthValue !== 'default' ? depthValue : '深度待确认')}`;
  $('#current-effort').title = pending?.effort ? '待当前任务结束后生效' : '选择思维深度';
  $('#current-effort').disabled = (state.busy && !state.replyPending && !state.compacting) || (!hasSession && selected()?.status !== 'running');
  $('#current-model').disabled = !hasSession && !(selected()?.status === 'running' && modelChoices().length);
  $('#compact-button').disabled = state.compacting || !hasSession || selected()?.status !== 'running' || !supports('compact');
  const percentage = hasSession ? state.contextUsage : null;
  $('#context-usage').innerHTML = percentage == null ? '上下文 —' : `上下文 <strong class="context-percentage">${state.contextDetails?.percentageEstimated ? '≈' : ''}${percentage.toFixed(1)}%</strong>`;
  $('#context-usage').title = contextTooltip(hasSession ? state.contextDetails : null);
  $('#context-usage').classList.toggle('usage-high', percentage >= 80);
}
async function refreshContext() {
  const item = selected();
  if (!item?.sessionId || !supports('context')) return;
  const sessionId = item.sessionId;
  const model = state.configOptions.find(o => o.id === 'model')?.currentValue;
  const isCurrent = conversationScope.latest('context');
  try {
    const { result } = await api(`/api/instances/${item.id}/context`, 'POST', { sessionId });
    if (!isCurrent() || state.configOptions.find(o => o.id === 'model')?.currentValue !== model) return;
    const context = readContextResult(result, { provider: item.provider, model });
    if (context !== undefined) { setContextUsage(context); renderUsage(); }
  }
  catch (e) { if (isCurrent()) $('#context-usage').title = e.message; }
}
const creditRefreshes = new Map();
const creditRefreshInterval = 5 * 60 * 1000;
function renderCodexCredit(button, windows = []) {
  const slots = windows.length ? windows : [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
  const parts = slots.map(w => {
    const group = document.createElement('span');
    group.className = 'credit-window';
    const label = w.windowDurationMins === 300 ? '5H' : w.windowDurationMins === 10080 ? '周' : w.windowDurationMins >= 1440 ? Math.floor(w.windowDurationMins / 1440) + '天' : (w.windowDurationMins || '') + '分钟';
    const remaining = codexRemaining(w);
    for (const [kind, value] of [['label', label], ['percent', remaining], ['countdown', resetCountdown(w.resetsAt) || '—']]) {
      const span = document.createElement('span'); span.className = `credit-${kind}`; span.textContent = value; group.append(span);
    }
    return group;
  });
  button.replaceChildren();
  parts.forEach((part, index) => { if (index) button.append(' · '); button.append(part); });
}
async function refreshCredits(force = false, item = selected()) {
  if (!item || item.status !== 'running') return;
  const id = item.id;
  const button = document.createElement('button');
  const cached = creditRefreshes.get(id);
  if (cached?.html) { button.innerHTML = cached.html; button.title = cached.title; }
  if (cached?.pending || (!force && cached && Date.now() - cached.checkedAt < creditRefreshInterval)) {
    if (state.selected === id && cached.html) { $('#credit-usage').innerHTML = cached.html; $('#credit-usage').title = cached.title; }
    return;
  }
  const refresh = { ...cached, pending: true, checkedAt: Date.now() };
  creditRefreshes.set(id, refresh);
  const done = loadingRegion(button);
  try {
    const { usage } = await api(`/api/instances/${id}/usage`, 'POST', {});
    storeProfileUsage(item, usage);
    if (usage.provider === 'codex') {
      const limits = codexLimits(usage);
      const windows = [limits?.primary, limits?.secondary].filter(w => w && Number.isFinite(w.usedPercent));
      renderCodexCredit(button, windows);
      button.title = [limits?.planType ? `套餐 ${limits.planType}` : '套餐未知', ...windows.map(w => w.resetsAt ? '重置 ' + new Date(w.resetsAt * 1000).toLocaleString('zh-CN') : ''), '点击刷新'].filter(Boolean).join('\n'); return;
    }
    const credit = usage.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
    const valid = credit && Number.isFinite(credit.limit) && Number.isFinite(credit.used);
    button.textContent = !credit ? '积分 —' : credit.hasLimit === false ? '积分 ∞' : valid ? `${usage.bonusCredits?.length || usage.addOnCredits?.length ? '套餐余量' : '剩余积分'} ${Math.max(0, credit.limit - credit.used).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '积分 —';
    const countdown = billingResetCountdown(usage.billingCycleReset);
    if (countdown) button.append(` · ${countdown}`);
    button.title = [usage.planName, valid ? `已用 ${credit.used} / ${credit.limit}` : '', usage.billingCycleReset ? `重置 ${usage.billingCycleReset}` : '', ...(usage.bonusCredits || []).map(x => `奖励积分：${JSON.stringify(x)}`), ...(usage.addOnCredits || []).map(x => `加购积分：${JSON.stringify(x)}`), '点击刷新'].filter(Boolean).join('\n');
  } catch (e) { if (state.selected === id) button.title = e.message + ' · 点击重试'; }
  finally {
    done();
    refresh.pending = false;
    refresh.text = button.textContent; refresh.html = button.innerHTML; refresh.title = button.title;
    if (state.selected === id) {
      $('#credit-usage').innerHTML = refresh.html; $('#credit-usage').title = refresh.title;
    }
  }
}
$('#credit-usage').onclick = () => refreshCredits(true);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { for (const item of state.instances) void refreshCredits(false, item); } });
setInterval(() => { if (!document.hidden) { for (const item of state.instances) void refreshCredits(false, item); } }, creditRefreshInterval);
const conversationView = createConversationView({
  state,
  selected,
  renderQueue,
  isCompacting: () => state.compacting,
  compactElapsed,
  aiMarker,
  icon,
  esc,
});
const { renderMessages, scheduleMessageRender } = conversationView;
function replayHistory(events) { conversationView.replayHistory(events, handleUpdate); }
function renderCommands() { $('#command-options').innerHTML = state.commands.map(c => `<button class="command-option" data-command="${esc(c.name)}"><b class="command-name">${esc(c.name)}</b><span class="command-description" title="${esc(c.description || '')}">${esc(c.description || '')}</span></button>`).join(''); $('#command-options').querySelectorAll('.command-option').forEach(b => b.onclick = () => { if (b.dataset.command === '/model') { $('#command-menu').classList.add('hidden'); openModels(); return; } $('#prompt-input').value = b.dataset.command + ' '; $('#prompt-input').dispatchEvent(new Event('input', { bubbles: true })); $('#prompt-input').focus(); $('#command-menu').classList.add('hidden'); }); }
function resetLogin(message = '') {
  for (const id of ['login-link-wrap', 'login-code-wrap', 'login-interaction', 'cancel-login']) $('#' + id).classList.add('hidden');
  $('#login-link').removeAttribute('href'); $('#login-link').textContent = ''; $('#login-code').textContent = ''; $('#login-response').value = '';
  $('#login-instructions').textContent = message; $('#login-button').classList.remove('hidden');
}
$('#cancel-login').onclick = async () => {
  const item = selected(); if (!item) return;
  $('#cancel-login').disabled = true;
  try { await api(`/api/instances/${item.id}/login-cancel`, 'POST', {}); if (state.selected === item.id) resetLogin('已取消'); }
  catch (e) { toast(e); }
  finally { $('#cancel-login').disabled = false; }
};
function showLogin(data) {
  $('#resource-settings').open = true;
  $('#cancel-login').classList.remove('hidden'); $('#login-button').classList.add('hidden');
  const urls = data.urls || [];
  if (urls.length) {
    const link = urls.find(url => /user_code=|verification|device|authorize/i.test(url)) || urls[0];
    $('#login-link-wrap').classList.remove('hidden'); $('#login-link').href = link; $('#login-link').textContent = link;
    $('#login-instructions').textContent = '在浏览器中打开链接';
    if (data.code && !link.includes(data.code)) { $('#login-code-wrap').classList.remove('hidden'); $('#login-code').textContent = data.code; }
  } else $('#login-instructions').textContent = /无法启动|错误|error:/i.test(data.text || '') ? data.text.slice(-250) : '获取中…';
}
async function showPermission(d, instanceId) {
  const params = d.params || {};
  if (params.questions) {
    const answers = await confirmAction({ title: 'Codex 需要补充信息', confirmLabel: '提交', body: params.questions.map((q,i) => `<label>${esc(q.question)}${q.options?.length ? `<small>${q.options.map(o => esc(o.label + '：' + o.description)).join('<br>')}</small>` : ''}<input autocomplete="off" type="${q.isSecret ? 'password' : 'text'}" data-answer="${i}" /></label>`).join(''), collect: modal => Object.fromEntries(params.questions.map((q,i) => [q.id, { answers: [modal.querySelector(`[data-answer="${i}"]`).value] }])) });
    return api(`/api/instances/${instanceId}/permission`, 'POST', { requestId: d.id, answers: answers || {} }).catch(e => toast(e));
  }
  const options = params.options || []; if (!options.length) return;
  const label = params.toolCall?.title || 'CLI 请求执行操作'; const chosen = await confirmAction({ title: '操作审核', body: `<p>${esc(label)}</p>`, confirmLabel: options.find(o => o.kind?.startsWith('allow'))?.name || '允许', cancelLabel: '拒绝' });
  const option = options.find(o => chosen ? o.kind?.startsWith('allow') : o.kind?.startsWith('reject')) ;
  if (!option) return toast('代理未提供对应的权限选项，未提交授权');
  api(`/api/instances/${instanceId}/permission`, 'POST', { requestId: d.id, optionId: option.optionId }).catch(e => toast(e));
}
async function showExternalUrl(d) { const link = d.url || d.externalUrl; if (!link || !/^https?:\/\//i.test(link)) return; if (await confirmAction({ title: '打开链接', body: `<p>Kiro 请求在新标签页打开：</p><p class="confirm-path">${esc(link)}</p>`, confirmLabel: '打开' })) window.open(link, '_blank', 'noopener'); }
async function refresh() {
  const data = await api('/api/state'); state.defaultImportPath = data.defaultImportPath; state.instances = reconcileProfiles(state.instances, data.instances);
  for (const item of state.instances) for (const sid of item.activeSessionIds || []) Object.assign(activityFor(`${item.id}:${sid}`), { busy: true, replyPending: true });
  loadFormDefaults(data.formDefaults || {});
  resources.hydrate();
  await migrateLegacyWork(resources);
  const saved = restoreActiveTab();
  if (!state.selected) {
    const preferred = saved?.instanceId && state.instances.some(x => x.id === saved.instanceId) ? state.instances.find(x => x.id === saved.instanceId) : null;
    state.selected = preferred?.id || state.instances[0]?.id || null;
    if (preferred && saved?.sessionId && preferred.conversations?.some(c => c.sessionId === saved.sessionId)) preferred.sessionId = saved.sessionId;
  }
  if (state.selected && !state.instances.some(x => x.id === state.selected)) state.selected = state.instances[0]?.id || null;
  rememberActiveTab(); render();
  if (state.selected && !state.source) { connectEvents(selected()); await loadSession(selected().sessionId); }
}
const { openCreate, closeCreate } = createProfilesController({ state, selected, resources, selectInstance, render, clearChatWork: (...args) => clearChatWork(...args), refresh });
async function connectSelected() {
  const item = selected();
  if (!item) return;
  try { await loadSession(item.sessionId); } catch (error) { toast(error); }
  if (selected() === item) void refreshCredits();
}
$('#start-button').onclick = connectSelected;
$('#connect-button').onclick = connectSelected;
$('#stop-button').onclick = async () => { const item = selected(); if (!item) return; try { await api(`/api/instances/${item.id}/stop`, 'POST', {}); item.status = 'stopped'; if (selected()?.id === item.id) render(); } catch (e) { toast(e); } };
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const input = document.createElement('textarea'); input.value = text; document.body.append(input); input.select();
      const copied = document.execCommand('copy'); input.remove(); if (!copied) throw new Error('copy failed');
    }
  } catch { toast('浏览器未允许复制，请选中内容手动复制'); }
}
$('#copy-login').onclick = () => copyText($('#login-link').href);
$('#copy-code').onclick = () => copyText($('#login-code').textContent);
$('#transfer-chat').onclick = async () => {
  if (state.busy || state.queueDraining) return toast('请先停止当前任务');
  const item = selected(), sessionId = item?.sessionId;
  if (!sessionId) return;
  const targets = state.instances.filter(profile => profile.id !== item.id && !profile.archived);
  if (!targets.length) return toast('请先添加另一份配置');
  const isCurrent = conversationScope.capture();
  const targetId = await chooseTransferTarget(targets);
  if (!targetId || !isCurrent()) return;
  const activity = activityFor(`${item.id}:${sessionId}`);
  const button = $('#transfer-chat'); button.disabled = true; activity.busy = true;
  state.queueMayContinue = false;
  try {
    await composerDefaults.flush(item);
    if (!await resources.flush()) throw new Error('草稿或队列尚未保存，请重试');
    if (!isCurrent()) return;
    button.textContent = '迁移中…';
    const result = await api(`/api/instances/${item.id}/transfer`, 'POST', { sessionId, targetId });
    resources.remove(item.id, sessionId);
    const snapshot = await api('/api/state'), activate = isCurrent();
    state.instances = reconcileProfiles(state.instances, snapshot.instances); resources.hydrate();
    const sourceRemoved = item.sessionId === sessionId;
    if (sourceRemoved) item.sessionId = snapshot.instances.find(profile => profile.id === item.id)?.sessionId || null;
    activity.busy = false;
    if (activate) {
      const target = state.instances.find(profile => profile.id === result.targetId);
      if (target) target.sessionId = result.sessionId;
      selectInstance(result.targetId);
    }
    else if (sourceRemoved && state.selected === item.id) await loadSession(item.sessionId);
    focusPromptInput();
  } catch (error) { toast(error, { prefix: '迁移失败：', suffix: '' }); }
  finally { activity.busy = false; button.textContent = '迁移'; renderSessions(); }
};
$('#clear-chat').onclick = async () => {
  if (state.busy || state.queueDraining) return toast('请等待当前任务完成');
  const item = selected();
  if (!item?.sessionId || !await ensureConnected(item) || selected() !== item) return;
  await executePrompt('/clear', true);
};
$('#command-toggle').onclick = () => $('#command-menu').classList.toggle('hidden'); document.addEventListener('click', e => { if (!e.target.closest('#command-menu') && !e.target.closest('#command-toggle')) $('#command-menu').classList.add('hidden'); });


$('#composer-defaults').onclick = async () => {
  const button = $('#composer-defaults');
  button.disabled = true;
  try { await composerDefaults.reset(); }
  catch (error) { toast(error, { prefix: '重置失败：', suffix: '' }); }
  finally { renderUsage(); }
};


function compactElapsed() {
  if (!state.compactStartedAt) state.compactStartedAt = performance.now();
  const seconds = Math.floor((performance.now() - state.compactStartedAt) / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
// One browser clock also covers queued compaction and switching conversations.
setInterval(() => {
  const elapsed = $('#compact-elapsed');
  if (elapsed && state.compacting) elapsed.textContent = compactElapsed();
}, 1000);
let autoCompactEnabled = false;
let compactThreshold = 80;
$('#auto-compact').checked = autoCompactEnabled;
$('#compact-threshold').value = compactThreshold;
$('#compact-threshold-display').textContent = `${compactThreshold}%`;
function compressionKey() { return selected()?.sessionId ? `${state.selected}:${selected().sessionId}` : null; }
function syncCompressionSettings() {
  const key = compressionKey(), value = composerWorkSettings(selected(), resources.get(key));
  autoCompactEnabled = value.autoCompact === true;
  compactThreshold = value.threshold || 80;
  $('#auto-compact').checked = autoCompactEnabled;
  $('#auto-compact').disabled = !selected();
  $('#auto-resize').checked = value.autoResize !== false;
  $('#auto-resize').disabled = !selected();
  $('#compact-threshold').value = compactThreshold;
  $('#compact-threshold-display').textContent = `${compactThreshold}%`;
}
function compressionLocked(key) { return resources.get(key).compactionBlocked === true; }
function lockCompression(key) { resources.set(key, { compactionBlocked: true }); }
async function changeComposerSetting(patch) {
  const key = compressionKey();
  if (key) resources.set(key, patch);
  try { await composerDefaults.remember(patch); } catch (error) { toast(error, { prefix: '默认值保存失败：', suffix: '' }); }
}
$('#auto-resize').onchange = () => void changeComposerSetting({ autoResize: $('#auto-resize').checked });
$('#auto-compact').onchange = () => { autoCompactEnabled = $('#auto-compact').checked; void changeComposerSetting({ autoCompact: autoCompactEnabled }); };
const thresholdInput = $('#compact-threshold');
const thresholdDisplay = $('#compact-threshold-display');
thresholdDisplay.onclick = () => {
  thresholdDisplay.classList.add('hidden'); thresholdInput.classList.remove('hidden');
  thresholdInput.value = compactThreshold; thresholdInput.dataset.original = String(compactThreshold); thresholdInput.focus(); thresholdInput.select();
};
thresholdInput.onblur = () => {
  compactThreshold = Math.min(100, Math.max(1, Number(thresholdInput.value) || compactThreshold));
  thresholdInput.value = compactThreshold; thresholdDisplay.textContent = `${compactThreshold}%`;
  thresholdInput.classList.add('hidden'); thresholdDisplay.classList.remove('hidden');
  if (compactThreshold !== Number(thresholdInput.dataset.original)) void changeComposerSetting({ threshold: compactThreshold });
};
thresholdInput.onkeydown = event => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault(); event.stopPropagation();
  if (event.key === 'Escape') thresholdInput.value = compactThreshold;
  thresholdInput.blur(); thresholdDisplay.focus();
};
async function compactSession(clearInput = false) {
  if (state.busy) return toast('请等待当前回复完成');
  const item = selected();
  if (!item?.sessionId || item.status !== 'running') return;
  if (clearInput) $('#prompt-input').value = ''; saveDraft();
  state.busy = true; state.compacting = true; state.queueMayContinue = false; lockCompression(compressionKey());
  const originalSession = item.sessionId, key = queueKey(), activity = activityFor(key);
  const compactButton = $('#compact-button');
  compactButton.disabled = true;
  state.compactStartedAt = performance.now();
  renderMessages(true);
  try {
    const data = await runCompaction(item.id, originalSession);
    activity.queueMayContinue = data.status === 'completed';
    if (queueKey() !== key) return;
    const text = data.status === 'completed' ? '上下文已压缩' : data.status === 'failed' ? `压缩失败${data.error ? `：${typeof data.error === 'string' ? data.error : JSON.stringify(data.error)}` : ''}` : data.status === 'cancelled' ? '压缩已取消' : '压缩结果未确认，未收到完成通知';
    if (!['completed', 'failed', 'cancelled', 'unconfirmed'].includes(data.status)) state.messages.push({ role: 'status', text });
    state.queueMayContinue = data.status === 'completed';
  } catch (e) { if (queueKey() === key) state.messages.push({ role: 'status', text: `压缩失败：${e.message}` }); }
  finally {
    activity.busy = false; activity.compacting = false; restoreRunningTask(activity);
    if (queueKey() !== key) return;
    await applyPendingModelOptions();
    refreshContext();
    $('#compact-button').textContent = '压缩'; renderUsage(); renderMessages(true);
  }
}
async function requestCompression() {
  const key = queueKey();
  if (!key || state.compacting) return;
  if (!state.busy && !await applyPendingModelOptions()) return;
  if (queueKey() !== key) return;
  const entries = activeQueue();
  if (entries.some(entry => entry.kind === 'compact')) return;
  if (state.busy || state.queueDraining || entries.length) {
    if (!promptQueues.has(key)) promptQueues.set(key, entries);
    entries.unshift({ id: crypto.randomUUID(), kind: 'compact', text: '压缩' });
    renderQueue();
    if (!state.cancelRequested) await queueClient.resume(selected(), selected()?.sessionId);
    return;
  }
  await compactSession(false);
}
$('#compact-button').onclick = async () => { await requestCompression(); await drainQueue(); };
async function promptRequest(item, text, queued, sessionId = item.sessionId) {
  const key = `${item.id}:${sessionId}`, activity = activityFor(key);
  activity.localRequest = true; activity.replyPending = true; activity.cancelRequested = false; renderCancelReply();
  try { return await api(`/api/instances/${item.id}/prompt`, 'POST', { text, queued, sessionId }); }
  finally { activity.localRequest = false; activity.replyPending = false; restoreRunningTask(activity); if (queueKey() === key) renderCancelReply(); }
}
async function executePrompt(text, queued = false) {
  if (!text || state.busy) return; const item = selected(); if (!item || item.status !== 'running') return toast('请先连接');
  if (!item.sessionId) return toast('请先新建会话');
  const targetKey = queueKey();
  if (!await applyPendingModelOptions() || queueKey() !== targetKey) return;
  if (text === '/compact') { if (!queued) $('#prompt-input').value = ''; saveDraft(); await requestCompression(); return; }
  if (text === '/model') { if (!queued) $('#prompt-input').value = ''; saveDraft(); openModels(); return; }
  if (text.startsWith('/model ')) { openModels(); await changeModel(text.slice(7).trim()); if (!queued) $('#prompt-input').value = ''; saveDraft(); return; }
  if (text === '/clear') {
    if (!queued) $('#prompt-input').value = '';
    saveDraft(); persistChatWork();
    if (!await resources.flush()) return toast('会话状态尚未保存，请重试');
    if (queueKey() !== targetKey) return;
    state.busy = true; state.queueMayContinue = false;
    const previousId = item.sessionId, activity = activityFor(), isCurrent = conversationScope.capture();
    try {
      const data = await api(`/api/instances/${item.id}/clear`, 'POST', { sessionId: previousId, trustAllTools: item.conversations?.find(entry => entry.sessionId === previousId)?.trustAllTools !== false });
      item.conversations = (item.conversations || []).filter(entry => entry.sessionId !== previousId);
      applyCreatedSession(item, data, isCurrent());
    } catch (e) { toast(e); }
    finally { activity.busy = false; renderCancelReply(); renderQueue(); focusPromptInput(); }
    return;
  }
  if (!queued) $('#prompt-input').value = ''; saveDraft(); state.messages.push({ role: 'user', text }); state.busy = true; renderMessages(true);
  if (text === '/help') { state.queueMayContinue = true; state.messages.push({ role: 'assistant', text: `快捷命令\n${state.commands.map(c => `${c.name}  ${c.description}`).join('\n')}\n\n其他 / 命令作为文本发送，具体支持由当前 CLI 决定。` }); state.busy = false; renderMessages(true); renderQueue(); return 'completed'; }

  const sessionId = item.sessionId, key = `${item.id}:${sessionId}`, activity = activityFor(key);
  const mode = text.match(/^\/mode\s+(\S+)(?:\s+([\s\S]+))?$/);
  let outcome;
  try {
    if (mode) await api(`/api/instances/${item.id}/mode`, 'POST', { modeId: mode[1], sessionId });
    if (!mode || mode[2]) {
      const response = await promptRequest(item, mode ? mode[2] : text, queued, sessionId);
      outcome = response.result?.stopReason;
      if (outcome === 'cancelled') activity.cancelRequested = true;
    } else {
      outcome = 'end_turn';
      if (queueKey() === key) state.messages.push({ role: 'assistant', text: `已切换模式：${mode[1]}` });
    }
  } catch (e) {
    if (!activity.cancelRequested && queueKey() === key) state.messages.push({ role: 'assistant', text: `请求失败：${e.message}`, error: true });
  }
  const cancelled = activity.cancelRequested;
  activity.busy = false; activity.cancelRequested = false; restoreRunningTask(activity);
  activity.queueMayContinue = !cancelled && outcome === 'end_turn';
  if (queueKey() !== key) return cancelled ? 'cancelled' : 'completed';
  state.queueMayContinue = activity.queueMayContinue;
  const last = [...state.messages].reverse().find(m => m.role === 'assistant'); if (last) last.final = true;
  await applyPendingModelOptions(); renderCancelReply(); renderMessages(true); renderQueue(); refreshCredits();
  return cancelled ? 'cancelled' : 'completed';
}

const { promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, insertAttachment } = createChatStorage({
  selected, resources,
  getQueueEditor: () => queueView.getEditor(),
  clearQueueEditor: () => queueView.clearEditor(),
});


function queueKey() { const item = selected(); return item?.sessionId ? `${item.id}:${item.sessionId}` : null; }
function activeQueue() { return promptQueues.get(queueKey()) || []; }
const queueView = createQueueView({ state, selected, activityFor, activeQueue, saveDraft, persistChatWork, beginEdit: async () => {
  const item = selected(), sessionId = item.sessionId, activity = activityFor(), enabled = activity.queueMayContinue;
  try { await queueClient.pause(item, sessionId); }
  catch (error) { toast(error); return null; }
  return () => {
    if (enabled && !['failed', 'cancelled', 'unconfirmed'].includes(activity.lastTaskStatus)) void queueClient.resume(item, sessionId);
  };
} });
function renderQueue() { queueView.renderQueue(); renderSaveStatus(); }
$('#queue-resume').onclick = async () => {
  if (state.busy || state.queueDraining || !activeQueue().length) return;
  if (!await ensureSession(selected())) return;
  state.queueMayContinue = true;
  drainQueue();
};
function addPromptToQueue(text) {
  const input = $('#prompt-input'), key = queueKey();
  if (!text || !key) return;
  if (text === '/compact') { input.value = ''; saveDraft(); void requestCompression(); return; }
  if (!promptQueues.has(key)) promptQueues.set(key, []);
  promptQueues.get(key).push({ id: crypto.randomUUID(), text });
  input.value = ''; saveDraft(); renderQueue();
  // An idle Tab starts the queue; an active turn releases it only on end_turn.
  if (!state.busy && !state.queueDraining) state.queueMayContinue = true;
  if (!state.cancelRequested) void queueClient.resume(selected(), selected()?.sessionId);
}
async function ensureSession(item) {
  const originalSessionId = item?.sessionId, isCurrent = conversationScope.capture();
  try { await (originalSessionId ? composerDefaults.flush(item) : composerDefaults.refresh(item)); } catch (error) { toast(error, { prefix: '默认值尚未保存：', suffix: '' }); return false; }
  const creationSettings = item && !originalSessionId ? sessionCreationSettings(item.settings) : null;
  const restoring = sessionLoads.get(`${item?.id}:${originalSessionId}`);
  if (restoring) {
    try { await restoring; } catch (error) { toast(error); return false; }
  }
  if (!item || !isCurrent()) return false;
  const needsReplay = item.conversations?.find(entry => entry.sessionId === originalSessionId)?.disconnected;
  if (!await ensureConnected(item) || !isCurrent()) return false;
  if (item.sessionId) {
    if (state.busy && item.status === 'running') return true;
    const sessionId = item.sessionId;
    try {
      const entry = await api(`/api/instances/${item.id}/select-session`, 'POST', { sessionId, connect: true });
      if (!isCurrent()) return false;
      if (entry.init) acceptInit(entry.init);
      acceptSession(entry.session);
      if (needsReplay) { state.messages = []; replayHistory(entry.events); }
      return true;
    } catch (error) { toast(error); return false; }
  }
  if (state.busy) return false;
  const input = $('#prompt-input');
  const key = queueKey() || `${item.id}:@new`, activity = activityFor(key);
  activity.busy = true; input.disabled = true;
  try {
    const data = await api(`/api/instances/${item.id}/sessions`, 'POST', { cwd: '', settings: creationSettings });
    const activate = isCurrent();
    applyCreatedSession(item, data, activate);
    return activate;
  } catch (e) { toast(e, { prefix: '自动创建会话失败：', suffix: '' }); return false; }
  finally { activity.busy = false; renderSessions(); focusPromptInput(); }
}
async function enqueuePrompt() {
  const text = $('#prompt-input').value.trim();
  if (!text) return;
  if (!await ensureSession(selected())) return;
  addPromptToQueue(text);
}
const queueClient = createQueueClient({ api, resources, persist: persistChatWork, onSnapshot: acceptQueueSnapshot, report: (error, key) => { activityFor(key).queueAttention = error.message; if (queueKey() === key) renderQueue(); } });
function acceptQueueSnapshot(item, data) {
  const key = `${item.id}:${data.sessionId}`, activity = activityFor(key);
  if (activity.queueGeneration === data.generation && (activity.queueRevision || 0) > data.revision) return;
  activity.queueGeneration = data.generation; activity.queueRevision = data.revision;
  if (data.workState) {
    resources.accept(key, data.workState);
    const entry = item.conversations?.find(entry => entry.sessionId === data.sessionId);
    if (entry) entry.workState = data.workState;
  }
  if (data.enabled) activity.queueAttention = '';
  activity.queueMayContinue = data.enabled;
  activity.queueDraining = data.draining;
  if (queueKey() === key) { syncDraft(); renderQueue(); renderUsage(); }
}
async function drainQueue() {
  if (!state.queueMayContinue || !activeQueue().length) return;
  return queueClient.resume(selected(), selected()?.sessionId);
}
const steeringRequests = new Set();
async function steerPrompt() {
  const input = $('#prompt-input'), text = input.value.trim(), item = selected();
  if (!text || !item?.sessionId || !state.replyPending || state.cancelRequested || state.compacting) return;
  const sessionId = item.sessionId, key = `${item.id}:${sessionId}`;
  if (steeringRequests.has(key)) return;
  if (!extensions(state.initialized).includes('_session/steer')) return addPromptToQueue(text);
  steeringRequests.add(key);
  try {
    await api(`/api/instances/${item.id}/steer`, 'POST', { text, sessionId });
    // Acknowledgement only means accepted; the CLI decides when to consume it.
    // Never clear another session's draft after a delayed acknowledgement.
    if (selected()?.id === item.id && selected()?.sessionId === sessionId && input.value.trim() === text) { input.value = ''; saveDraft(); }
  } catch (error) { toast(error); }
  finally { steeringRequests.delete(key); }
}
async function sendPrompt() {
  const input = $('#prompt-input'), text = input.value.trim();
  if (!text) return;
  const item = selected();
  if (!await ensureSession(item)) return;
  if (text === '/compact') { input.value = ''; saveDraft(); await requestCompression(); return; }
  // Preserve queued work when sending while another operation is busy.
  if (state.busy || state.queueDraining || activeQueue().length) {
    addPromptToQueue(text);
    return;
  }
  state.queueMayContinue = false;
  const key = queueKey();
  await executePrompt(text);
  if (queueKey() === key) await drainQueue();
}
$('#prompt-input').addEventListener('keydown', e => {
  if (e.isComposing) return;
  if (e.key === 'Escape' && state.replyPending) { e.preventDefault(); e.stopPropagation(); cancelReply(); return; }
  if (e.key === 'Tab' && !e.shiftKey && e.currentTarget.value.trim()) { e.preventDefault(); enqueuePrompt(); return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (e.currentTarget.value.trim() === '/compact') sendPrompt(); else if (state.replyPending) steerPrompt(); else sendPrompt();
  }
});
$('#cancel-reply').onclick = cancelReply;
// The contenteditable grows intrinsically; CSS caps its height and enables scrolling.
$('#prompt-input').addEventListener('input', () => { saveDraft(); });
bindAutoCompact({
  input: $('#prompt-input'),
  snapshot: () => ({
    key: compressionKey(), enabled: autoCompactEnabled,
    busy: state.busy || state.compacting, queued: state.queueDraining || activeQueue().length > 0,
    blocked: compressionLocked(compressionKey()), supported: supports('compact'),
    running: selected()?.status === 'running', usage: state.contextUsage, threshold: compactThreshold,
  }),
  compact: () => compactSession(false),
});
$('#new-chat').onclick = async () => {
  sessionDialogScope.invalidate();
  const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture();
  try { await composerDefaults.refresh(item); } catch (error) { toast(error, { prefix: '默认值读取失败：', suffix: '' }); return; }
  if (!item || !isCurrent() || !dialogCurrent()) return;
  $('#session-resize').checked = selected().settings.autoResize !== false; $('#session-auto').checked = selected().settings.autoCompact; $('#session-threshold').value = selected().settings.threshold;
  $('#session-cwd').value = ''; $('#session-trust-tools').checked = selected().settings.trustAllTools; $('#session-error').classList.add('hidden');
  $('#session-modal').classList.remove('hidden'); $('#session-cwd').focus();
};
$('#session-close').onclick = $('#session-cancel').onclick = () => { sessionDialogScope.invalidate(); $('#session-modal').classList.add('hidden'); };
function applyCreatedSession(item, data, activate = true) {
  const entry = data.entry || { sessionId: data.sessionId, title: `会话 ${(item.conversations || []).length + 1}`, cwd: data.session.cwd, createdAt: new Date().toISOString(), session: data.session };
  if (entry.workState) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState);
  item.conversations ||= [];
  if (!item.conversations.some(c => c.sessionId === entry.sessionId)) item.conversations.push(entry);
  if (!activate) { renderSessions(); return; }
  conversationScope.invalidate();
  if (state.selected === item.id) migrateNewDraft(item, data.sessionId);
  if (state.selected === item.id) { persistChatWork();  }
  item.sessionId = data.sessionId;
  if (state.selected === item.id) rememberActiveTab();
  if (state.selected !== item.id) return;
  state.messages = []; acceptSession(data.session); renderSessions(); renderMessages();
}
$('#session-create').onclick = async () => {
  const button = $('#session-create');
  if (button.disabled) return;
  const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture(), label = button.textContent;
  button.disabled = true;
  $('#session-modal').classList.add('hidden');
  const panel = document.querySelector('.chat-panel');
  const overlay = document.createElement('div');
  overlay.className = 'session-creating-overlay';
  overlay.setAttribute('role', 'status');
  overlay.textContent = '创建中…';
  panel.append(overlay);
  let creationFailed = false;
  const releaseCreation = () => { if (!creationFailed) overlay.remove(); };
  const failCreation = error => {
    creationFailed = true;
    overlay.replaceChildren();
    const content = document.createElement('div');
    const reason = document.createElement('p'); reason.textContent = `创建失败：${error.message || error}`;
    const close = document.createElement('button'); close.className = 'text-button'; close.textContent = '返回会话'; close.onclick = () => overlay.remove();
    content.append(reason, close); overlay.append(content);
  };
  try { await composerDefaults.flush(item); } catch (error) { failCreation(error); button.disabled = false; return; }
  if (!isCurrent() || !dialogCurrent()) { releaseCreation(); button.disabled = false; return; }
  const request = { settings: sessionCreationSettings(item.settings, { autoResize: $('#session-resize').checked, autoCompact: $('#session-auto').checked, threshold: Number($('#session-threshold').value), trustAllTools: $('#session-trust-tools').checked }), cwd: $('#session-cwd').value.trim() };
  button.disabled = true; button.textContent = '创建中…'; $('#session-error').classList.add('hidden');
  try {
    if (!await ensureConnected(item)) throw new Error($('#connection-error').textContent || '连接 CLI 失败');
    const data = await api(`/api/instances/${item.id}/sessions`, 'POST', request);
    applyCreatedSession(item, data, isCurrent() && dialogCurrent());
    if (dialogCurrent()) { $('#session-modal').classList.add('hidden'); focusPromptInput(); }
  } catch (e) { if (!dialogCurrent()) return; failCreation(e); }
  finally { releaseCreation(); button.disabled = false; button.textContent = label; }
};
$('#session-cwd').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!$('#session-create').disabled) $('#session-create').click(); } };
for (const [button, target] of [['#open-workspace', 'workspace'], ['#workspace-directory-shortcut', 'workspace'], ['#open-session-directory', 'session'], ['#session-directory-shortcut', 'session']]) {
  $(button).onclick = async () => {
    const item = selected(); if (!item || (target === 'session' && !item.sessionId)) return;
    try { await api(`/api/instances/${item.id}/open-directory`, 'POST', { target, sessionId: item.sessionId }); }
    catch (e) { toast(e); }
  };
}
$('#copy-cli').onclick = async () => {
  const item = selected();
  const home = item.home;
  const cwd = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const env = { HOME: home, USERPROFILE: home, KIRO_HOME: home + '/.kiro', CODEX_HOME: home + '/.codex', XDG_CONFIG_HOME: home + '/.config', XDG_DATA_HOME: home + '/.local/share' };
  try {
  const { binary } = await api('/api/cli-command', 'POST', { id: item.id });
  if (item.platform === 'win32') {
    const ps = value => "'" + value.replaceAll("'", "''") + "'";
    const windowsEnv = { ...env, APPDATA: home + '/AppData/Roaming', LOCALAPPDATA: home + '/AppData/Local' };
    copyText(`Set-Location -LiteralPath ${ps(cwd)}; ${Object.entries(windowsEnv).map(([k,v]) => `$env:${k}=${ps(v)}`).join('; ')}; $env:PATH=${ps(binary.slice(0, Math.max(binary.lastIndexOf('\\'), binary.lastIndexOf('/'))))}+[IO.Path]::PathSeparator+$env:PATH; & ${ps(binary)}`);
    return;
  }
  copyText(`cd -- ${quote(cwd)} && env ${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} PATH=${quote(binary.includes('/') ? binary.slice(0, binary.lastIndexOf('/')) : '.')}:"$PATH" ${quote(binary)}`);
  } catch (e) { toast(e); }
};
initSessionRename({ selected, renderSessions });
createHistoryController({ state, selected, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, clearChatWork });


bindDirectoryDrop('#import-path-label', '#field-import', '#modal-error');
bindDirectoryDrop('#session-path-label', '#session-cwd', '#session-error');

$('#import-account').onclick = () => openCreate(selected(), true);

bindSortable('#instance-list', '.instance-item', async ids => {
  const byId = new Map(state.instances.map(item => [item.id, item]));
  state.instances = ids.map(id => byId.get(id)).filter(Boolean);
  try { await api('/api/order/instances', 'PUT', { ids }); }
  catch (error) { toast(error, { prefix: '配置排序保存失败：', suffix: '' }); await refresh().catch(e => toast(e)); }
});
bindSortable('#session-list', '.session-item', async ids => {
  const item = selected();
  if (!item) return;
  const byId = new Map((item.conversations || []).map(entry => [entry.sessionId, entry]));
  item.conversations = ids.map(id => byId.get(id)).filter(Boolean);
  try { await api(`/api/instances/${item.id}/session-order`, 'PUT', { ids }); }
  catch (error) { toast(error, { prefix: '会话排序保存失败：', suffix: '' }); await refresh().catch(e => toast(e)); }
});

$('#config-import').onclick = () => { $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden'); $('#field-import').focus(); };
$('#config-login').onclick = () => { closeCreate(); $('#resource-settings').open = true; $('#login-button').click(); };


// Initialize listeners before loading state; async rendering uses the same controllers.
const { refreshProxyExit } = initProxy({ selected, render });
initSettings({ onProfilesImported: refresh });
initLayout();
refresh().catch(e => toast(e));

window.addEventListener('pagehide', () => { state.source?.close(); state.source = null; });
window.addEventListener('pageshow', event => { if (event.persisted) { void refresh().catch(e => toast(e)); } });

initSelects();

const slashSearch = initSlashSearch({ input: $('#prompt-input'), commands: () => cliCommands({ provider: selected()?.provider, compact: supports('compact'), modes: state.modes, advertised: state.advertisedCommands }), providerName: () => providerFor(selected()).name });
initPromptFiles({ selected, ensureSession, insertAttachment, imageResizeEnabled: item => sessionImageResize(item, resources.get(`${item.id}:${item.sessionId}`)) });

initTooltips();
