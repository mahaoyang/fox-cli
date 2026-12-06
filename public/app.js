import { initAttachmentLibrary } from './modules/attachment-library.js';
import { createAnnotationDrafts } from './modules/annotation-drafts.js';
import { createComposerFocus } from './features/composer/focus.js';
import { compactionText } from '../shared/policies/compaction.js';
import { createComposerDefaults } from './features/composer/defaults.js';
import { createModelsController } from './features/models/controller.js';
import { createProfilesController } from './features/profiles/controller.js';
import { createHistoryController } from './features/history/controller.js';
import { createAccountSwitching } from './features/accounts/switching.js';
import { createCompressionSettings } from './features/composer/compression-settings.js';
import { createSessionTabs } from './features/session/tabs.js';
import { createCredits } from './features/usage/credits.js';
import { createPrompting } from './features/composer/prompting.js';
import { createSessionEvents } from './features/session/events.js';
import { createLogin } from './features/accounts/login.js';
import { createAgentRequests } from './features/session/agent-requests.js';
import { createStartup } from './features/session/startup.js';
import { createSessionLoading } from './features/session/loading.js';
import { createAccountPanel } from './features/accounts/panel.js';
import { createViewScope } from './modules/view-scope.js';
import { finishCompactionActivity, createSessionActivity } from './modules/session-activity.js';
import { bindLocalPaths } from './modules/local-paths.js';
import { bindTranscriptCopy } from './modules/prompt-clipboard.js';
import { readContextUpdate, contextTooltip } from '../shared/policies/context-usage/index.js';
import { initTooltips } from './modules/hover-cards.js';
import { sessionImageResize, sessionCreationSettings } from '../shared/policies/settings.js';
import { settingSwitches } from './modules/setting-schema.js';
import { connectionStatus, clearConnection } from './modules/connection-state.js';
import { configureNotifications, syncNotificationScope } from './modules/notifications.js';
import { modelChoices as configModelChoices } from '../shared/policies/config-options.js';
import { effortNames, effortChoices, effortOption } from '../shared/policies/reasoning.js';
import { cliCommands, initSlashSearch } from './modules/slash-commands.js';
import { initPromptEditor } from './modules/prompt-editor.js';
import { initPromptFiles } from './modules/prompt-files.js';
import { initSessionRename } from './modules/session-ui.js';
import { calibrateFontMetrics } from './modules/ui-metrics.js';
calibrateFontMetrics();
document.fonts?.ready?.then(() => calibrateFontMetrics());
import { createResourceState } from './modules/resource-state.js';
import { providerFor, extensions, updateMetadata, turnCredits, creditEstimate, applyCreditEstimate } from '../shared/policies/providers.js';
import { createConversationView } from './modules/conversation-view.js';
import { bindDirectoryDrop } from './modules/directories.js';
import { initSelects } from './modules/select.js';
import { statusTone, aiMarker } from './modules/indicators.js';
import { $, icon, esc, toast, dismissToast } from './modules/ui.js';
import { setupChannels } from './modules/channels.js';
import { createSessionTools } from './modules/session-tools.js';
import { api } from './modules/api.js';
import { initLayout } from './modules/layout.js';
import { bindSortable } from './modules/sortable.js';
import { initSettings } from './modules/settings.js';
import { initProxy } from './modules/proxy.js';
import { browserPreference, rememberBrowserPreference } from './modules/preferences.js';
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
// Context counters are cached per session/model so tab switches need no CLI request.
const CONTEXT_SNAPSHOT_LIMIT = 64;
const contextSnapshots = new Map();
function currentModel() {
  return state.configOptions.find(option => option.id === 'model')?.currentValue;
}
function contextKey(item, sessionId, model) { return `${item.id}:${sessionId}:${model || ''}`; }

// Keep model changes, context invalidation and queued choices on the same state path.
function setContextUsage(context) {
  state.contextDetails = context;
  state.contextUsage = context?.percentage ?? null;
  const item = selected(), sessionId = item?.sessionId;
  if (!item || !sessionId || !context) return;
  const key = contextKey(item, sessionId, currentModel());
  contextSnapshots.delete(key);
  contextSnapshots.set(key, context);
  while (contextSnapshots.size > CONTEXT_SNAPSHOT_LIMIT) contextSnapshots.delete(contextSnapshots.keys().next().value);
}
function restoreContextUsage() {
  const item = selected();
  if (!item?.sessionId) return false;
  const key = contextKey(item, item.sessionId, currentModel());
  const cached = contextSnapshots.get(key);
  if (!cached) return false;
  setContextUsage(cached);
  return true;
}
function setConfigOptions(options) {
  const model = currentModel();
  state.configOptions = options || [];
  if (model !== currentModel()) setContextUsage(null);
}
const resources = createResourceState({ instances: () => state.instances, report: (message, key) => { activityFor(key).saveError = message; if ((queueKey() || `${state.selected}:@new`) === key) renderSaveStatus(); }, settled: key => { activityFor(key).saveError = ''; if ((queueKey() || `${state.selected}:@new`) === key) renderSaveStatus(); } });
const annotations = createAnnotationDrafts(resources);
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
const { focus: focusPromptInput } = createComposerFocus({
  input: $('#prompt-input'),
  root: $('.composer'),
  surfaces: ['#model-modal', '#effort-menu', '#target-menu', '#compact-threshold'].map(selector => $(selector)),
});

function supports(feature) { const methods = extensions(state.initialized); return methods.includes(feature === 'compact' ? 'session/compact' : 'session/context') || methods.includes(feature === 'compact' ? '_kiro/session/compact' : '_kiro/session/context'); }
function selected() { return state.instances.find(x => x.id === state.selected); }
// Account focus belongs to the account panel only. It never changes the chat's account.
function focused() { return state.instances.find(x => x.id === state.focus) || selected(); }
const { loginInfo, restoreLogin, resetLogin, showLogin } = createLogin({ focused });
function focusAccount(id) {
  state.focus = id && id !== state.selected ? id : null;
  $('#connection-error').classList.add('hidden');
  resetLogin(); restoreLogin(); renderList(); renderAccount(); syncFocusEvents();
}
function syncFocusEvents() {
  state.focusSource?.close(); state.focusSource = null;
  const target = focused();
  if (!target || target.id === state.selected) return;
  const src = new EventSource(`/api/events/${target.id}`); state.focusSource = src;
  const on = (name, handler) => src.addEventListener(name, event => { if (state.focusSource === src && focused()?.id === target.id) handler(event); });
  on('ready', e => { target.status = JSON.parse(e.data).status; renderAccountStatus(); renderList(); });
  on('status', e => { const data = JSON.parse(e.data); target.status = data.status; if ('loginPending' in data) target.loginPending = data.loginPending; renderAccountStatus(); renderList(); });
  on('login', e => { const d = JSON.parse(e.data); loginInfo.set(target.id, d); showLogin(d); });
  on('login-exit', e => { const d = JSON.parse(e.data); target.loginPending = false; loginInfo.delete(target.id); resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
}
bindLocalPaths({ selected, api, toast });
bindTranscriptCopy();
initAttachmentLibrary({ sessionId: () => selected()?.sessionId, legacyFiles: sid => state.instances.flatMap(item => item.conversations || []).find(entry => entry.sessionId === sid)?.files });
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
  const forceReady = active && state.cancelRequested && state.cancelForceReady;
  const label = stopping ? '正在断开…'
    : connectingBusy ? '取消并断开连接'
    : forceReady ? '停止无响应，点击强制断开连接'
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
  if (activity.cancelRequested) {
    if (activity.cancelForceReady) await disconnectProfile(item);
    return;
  }
  state.cancelRequested = true;
  activity.cancelForceReady = false;
  clearTimeout(activity.cancelForceTimer);
  activity.cancelForceTimer = setTimeout(() => {
    activity.cancelForceTimer = null;
    if (activity.cancelRequested && (activity.replyPending || activity.compacting)) {
      activity.cancelForceReady = true;
      if (queueKey() === key) renderCancelReply();
    }
  }, 2500);
  if (!compacting) for (const message of state.messages) if (message.role === 'tool' && !['completed', 'failed', 'cancelled'].includes(message.status)) message.status = 'cancelled';
  renderMessages(true); renderCancelReply();
  // Cancel this reply only; queue run/stop is controlled by its header button.
  try { await api(`/api/instances/${item.id}/cancel`, 'POST', { sessionId: item.sessionId }); }
  catch (error) {
    clearTimeout(activity.cancelForceTimer);
    activity.cancelForceTimer = null;
    if (activity.replyPending || activity.compacting) activity.cancelForceReady = true;
    else activity.cancelRequested = false;
    if (queueKey() === key) renderCancelReply();
    toast(error, { prefix: compacting ? '停止压缩失败：' : '停止失败：', suffix: '' });
  }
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
  const generation = stopGenerations.get(item.id) || 0;
  const task = (async () => {
    try {
      item.status = 'connecting';
      if (focused()?.id === item.id) $('#connection-error').classList.add('hidden');
      if (state.selected === item.id) render(); else renderAccount();
      const data = await api(`/api/instances/${item.id}/start`, 'POST', { sessionId: item.sessionId || undefined });
      if ((stopGenerations.get(item.id) || 0) !== generation) { item.status = 'stopped'; return false; }
      item.status = 'running';
      void refreshCredits(true, item);
      if (state.selected === item.id) { if (data.init) acceptInit(data.init); if (data.session && data.sessionId === item.sessionId && !hasSessionLoad(item.id)) acceptSession(data.session); else void refreshProfileModels(item); }
      return true;
    } catch (error) {
      if ((stopGenerations.get(item.id) || 0) !== generation) { item.status = 'stopped'; return false; }
      item.status = 'error';
      if (focused()?.id === item.id) {
        $('#connection-error').textContent = /not logged in/i.test(error.message) ? '未登录，请获取登录链接或导入配置。' : error.message;
        $('#connection-error').classList.remove('hidden');
      }
      return false;
    } finally { if (state.selected === item.id) render(); else renderAccount(); }
  })();
  connecting.set(item.id, task);
  try { return await task; } finally { connecting.delete(item.id); }
}
function setStatus(status) { status = connectionStatus(selected(), status); updateConnectionGate(); updateSessionDot(); renderAccountStatus(); }
function renderAccountStatus() {
  const item = focused();
  const status = connectionStatus(item, item?.status);
  const stopping = !!item && stoppingProfiles.has(item.id);
  $('#cancel-login').classList.toggle('hidden', !(item?.loginPending || status === 'login'));
  $('#login-button').classList.toggle('hidden', !!(item?.loginPending || status === 'login' || item?.simulation || item?.systemMode || ['deepseek', 'ccr'].includes(item?.provider)));
  $('#login-button').textContent = ['antigravity', 'claude'].includes(item?.provider) ? '复制终端登录命令' : '获取登录链接';
  $('#import-account').classList.toggle('hidden', ['deepseek', 'ccr', 'antigravity', 'claude'].includes(item?.provider));
  const chip = $('#status-chip');
  chip.dataset.state = statusTone(status);
  chip.classList.toggle('running', status === 'running');
  chip.innerHTML = `<i></i>${status === 'running' ? '已连接' : status === 'connecting' ? '连接中…' : status === 'error' ? '连接失败' : status === 'login' ? '等待授权' : '未连接'}`;
  const connectButton = $('#connect-button');
  connectButton.classList.toggle('hidden', !item || status === 'running' || status === 'login');
  connectButton.disabled = status === 'connecting' || stopping;
  connectButton.textContent = status === 'connecting' ? '连接中…' : status === 'error' ? '重试' : '连接';
  const stopButton = $('#stop-button');
  const canStop = !!item && (status === 'running' || status === 'connecting' || !!(item.activeSessionIds?.length));
  stopButton.classList.toggle('hidden', !canStop);
  stopButton.disabled = stopping;
  stopButton.textContent = stopping ? '断开中…' : '断开';
  stopButton.title = status === 'connecting' ? '取消连接并断开代理' : '手动断开连接并停止进行中的任务';
}
const { renderList, renderAccount, renderAccountStats } = createAccountPanel({ state, focused, focusAccount, refreshProxyExit: item => refreshProxyExit(item), renderAccountStatus, refreshCredits: (...args) => refreshCredits(...args), render });
function render() {
  if ($('#credit-usage').dataset.profile !== (state.selected || '')) renderCreditPlaceholder();
  renderList(); renderAccount(); const item = selected();
  if (!item) { $('#top-instance').textContent = '选择配置'; $('#session-directory-shortcut').title = ''; $('#session-directory-shortcut').disabled = true; return; }
  $('#top-instance').textContent = item.name; setStatus(item.status);
  renderSessions(); renderMessages(); renderUsage(); renderCancelReply();
}
let archiveSessionTab = () => {};
const { tabKey, tabOrder, saveTabOrder, renderSessionTabs, openSessionTab } = createSessionTabs({ state, selectInstance: (...args) => selectInstance(...args), loadSession: (...args) => loadSession(...args), archiveSessionTab: (...args) => archiveSessionTab(...args) });
function renderSessions() {
  syncDraft();
  if (typeof sessionTools !== 'undefined') sessionTools.syncSession();
  syncCompressionSettings();
  updateSessionDot();
  const item = selected();
  const entries = item?.conversations || [];
  if (item) {
    const cwd = entries.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd || '';
    $('#cwd-label').textContent = cwd;
    $('#session-directory-shortcut').title = cwd;
  }
  renderSessionTabs();
  $('#session-tab-new').disabled = !item;
  renderUsage();
  $('#open-session-directory').disabled = !item?.sessionId;
  $('#session-directory-shortcut').disabled = !item?.sessionId;
  $('#clear-chat').disabled = !item?.sessionId; $('#transfer-chat').disabled = !item?.sessionId; $('#delete-chat').disabled = !item;
  updateConnectionGate(item?.status);
  $('#prompt-input').disabled = !item || item.status === 'error';
  $('#prompt-placeholder').textContent = item?.sessionId ? '输入消息，/ 查看命令' : '输入消息将自动连接并新建会话';
  renderCancelReply();
}
const { sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession } = createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions: (...args) => applyPendingModelOptions(...args), connectEvents: (...args) => connectEvents(...args), conversationScope, drainQueue: (...args) => drainQueue(...args), ensureConnected, historyScope, persistChatWork: (...args) => persistChatWork(...args), refreshCredits: (...args) => refreshCredits(...args), refreshProfileModels: (...args) => refreshProfileModels(...args), rememberActiveTab, render, renderCreditPlaceholder: (...args) => renderCreditPlaceholder(...args), renderMessages: (...args) => renderMessages(...args), renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading: () => conversationView.showHistoryLoading(), closeSlashSearch: () => slashSearch.close(), state, syncFocusEvents });
async function refreshProfileModels(item) {
  void refreshCliDefault(item);
  const hasModels = () => state.configOptions.some(o => o.id === 'model' && o.options?.length);
  // A saved session whose options have not loaded yet still needs the profile catalog, so the model is switchable at once.
  const ccrSession = item.provider === 'ccr' && item.sessionId;
  if (item.simulation || item.status !== 'running' || (item.sessionId && hasModels() && !ccrSession)) return;
  const sessionId = item.sessionId;
  try {
    const data = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(item.settings.model || '')}`);
    if (state.selected !== item.id || item.sessionId !== sessionId) return;
    const catalog = data.configOptions?.find(o => o.id === 'model' && o.options?.length);
    if (!catalog) return;
    if (ccrSession) {
      const current = state.configOptions.find(o => o.id === 'model');
      if (JSON.stringify(current?.options) === JSON.stringify(catalog.options)) return;
      setConfigOptions([{ ...catalog, currentValue: current?.currentValue || catalog.currentValue }, ...state.configOptions.filter(o => o.id !== 'model')]);
    } else {
      if (sessionId && hasModels()) return;
      setConfigOptions(data.configOptions);
    }
    rebuildCommands();
    if (!$('#model-modal').classList.contains('hidden')) openModels();
  } catch (error) {
    if (state.selected === item.id) toast(error, { prefix: '模型列表加载失败：', suffix: '' });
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
  restoreContextUsage();
  const entry = selected()?.conversations?.find(c => c.sessionId === selected()?.sessionId);
  if (entry && session) entry.session = session;
  state.advertisedCommands = [];
  state.modes = session?.modes?.availableModes || []; rebuildCommands();
  $('#model-modal').classList.add('hidden');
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
const { renderCreditPlaceholder, refreshCredits, acceptUsage } = createCredits({ state, selected, currentModel: composerModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch: item => maybeAutoSwitch(item) });
const composerDefaults = createComposerDefaults({ state, selected, resources, render: () => { syncCompressionSettings(); renderUsage(); } });
const compression = createCompressionSettings({ state, selected, resources, composerDefaults });
const { compactElapsed, syncCompressionSettings, compressionKey } = compression;
const { modelRate, pendingModelOptions, applyPendingModelOptions, openModels, changeModel } = createModelsController({ state, selected, resources, queueKey: () => queueKey(), activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, ensureSession: (...args) => ensureSession(...args), rememberDefaults: composerDefaults.remember });
function estimateTokens(text = '') {
  if (!text) return 0;
  const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
  return Math.max(1, Math.round(cjk * 0.65 + (text.length - cjk) * 0.25));
}
function updateTokenRate(message, { outputTokens, final = false } = {}) {
  if (!message || message.role !== 'assistant' || !message.streamStartedAt) return;
  const elapsedMs = Math.max(final ? 100 : 0, Date.now() - message.streamStartedAt);
  message.streamElapsedMs = elapsedMs;
  if (Number.isFinite(outputTokens) && outputTokens > 0) {
    message.outputTokens = outputTokens;
    message.outputTokensEstimated = false;
  } else if (message.outputTokensEstimated !== false) {
    message.outputTokens = estimateTokens(message.text);
    message.outputTokensEstimated = true;
  }
  if ((final || elapsedMs >= 250) && elapsedMs > 0 && message.outputTokens > 0) {
    message.tokenRate = message.outputTokens / (elapsedMs / 1000);
  }
}
function handleUpdate(packet) {
  if (packet.sessionId && packet.sessionId !== selected()?.sessionId) return;
  const u = packet.update || packet; const kind = u.sessionUpdate;
  const context = readContextUpdate(u, { provider: selected()?.provider, model: currentModel() });
  if (context !== undefined && !packet.historyOnly) {
    if (context === null && selected()?.sessionId) contextSnapshots.delete(contextKey(selected(), selected().sessionId, currentModel()));
    setContextUsage(context); renderUsage();
  }
  if (kind === 'available_commands_update' && !packet.historyOnly) { state.advertisedCommands = u.availableCommands || []; rebuildCommands(); }
  if (kind === 'config_option_update' && !conversationView.isReplayingHistory) { setConfigOptions(u.configOptions || []); const entry = selected()?.conversations?.find(c => c.sessionId === selected()?.sessionId); if (entry) entry.session = { ...entry.session, configOptions: state.configOptions }; rebuildCommands(); if (!$('#model-modal').classList.contains('hidden') && !state.busy) openModels(); }
  if (kind === 'fox_compaction') {
    if (!conversationView.isReplayingHistory) finishCompactionActivity(activityFor());
    state.messages.push({ role: 'status', text: compactionText(u), compaction: true });
    scheduleMessageRender();
  }
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const role = kind === 'agent_thought_chunk' ? 'thought' : 'assistant', text = contentText(u.content);
    let last = u.messageId ? state.messages.find(m => m.role === role && m.messageId === u.messageId && m.historyOrigin === packet.historyOrigin) : state.messages.at(-1);
    if (!last || last.role !== role || last.historyOrigin !== packet.historyOrigin || (!u.messageId && last.final)) { last = { role, text: '', ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin, historyOnly: true } : {}), ...(u.messageId ? { messageId: u.messageId } : {}) }; state.messages.push(last); }
    last.text = u.replace ? text : last.text + text;
    if (role === 'assistant' && text && !packet.historyOnly && !conversationView.isReplayingHistory) {
      if (!last.streamStartedAt) last.streamStartedAt = Date.now();
      updateTokenRate(last);
    }
    scheduleMessageRender();
  }
  if (kind === 'session_info_update' && updateMetadata(u).kind === 'message_completed') {
    const message = state.messages.find(m => m.messageId === updateMetadata(u).messageId && m.historyOrigin === packet.historyOrigin);
    if (message) { message.final = true; if (!packet.historyOnly && !conversationView.isReplayingHistory) updateTokenRate(message, { final: true }); }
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
  if (kind === 'session_info_update' && updateMetadata(u).kind === 'turn_completion') {
    const meta = updateMetadata(u);
    const last = [...state.messages].reverse().find(m => m.role === 'assistant');
    if (last) {
      last.final = true;
      if (!packet.historyOnly && !conversationView.isReplayingHistory) updateTokenRate(last, { outputTokens: meta.outputTokens, final: true });
      const credits = turnCredits(u);
      if (credits !== undefined) { last.credits = credits; delete last.creditsEstimated; }
    }
    scheduleMessageRender();
  }
  const estimate = kind === 'session_info_update' ? creditEstimate(u) : undefined;
  if (estimate && applyCreditEstimate(state.messages, estimate, { create: !packet.historyOnly })) scheduleMessageRender();
}
function composerModel() {
  const option = state.configOptions.find(o => o.id === 'model');
  const value = pendingModelOptions()?.model || (!selected()?.sessionId && selected()?.settings?.model) || option?.currentValue;
  return modelChoices().find(o => o.value === value) || { value };
}
function renderUsage() {
  renderChatTarget();
  $('#composer-defaults').disabled = !selected();
  const hasSession = !!selected()?.sessionId;
  const option = state.configOptions.find(o => o.id === 'model');
  const pending = pendingModelOptions();
  const model = composerModel();
  const { value } = model;
  if (selected()?.provider === 'antigravity') renderCreditPlaceholder();
  const modelName = model?.name || value || '模型待确认';
  const modelLabel = selected()?.provider === 'codex' ? modelName.replace(/^gpt-/i, '') : modelName;
  const rate = value ? modelRate(model) : '';
  $('#current-model').textContent = `${modelLabel}${rate ? ` · ${rate}` : ''}`;
  $('#current-model').title = value ? `${value}${rate ? ` · ${selected()?.provider === 'codex' ? '价格估算' : '积分倍率'} ${rate}` : ''} · ${pending?.model ? '待当前任务结束后生效' : '点击切换模型'}` : '切换模型';
  const depth = effortOption(state.configOptions);
  $('#current-effort').classList.toggle('hidden', !effortChoices(depth).length || !!(pending?.model && pending.model !== option?.currentValue));
  $('#current-model').classList.toggle('setting-pending', !!pending?.model && pending.model !== option?.currentValue);
  $('#current-effort').classList.toggle('setting-pending', !!pending?.effort && pending.effort !== depth?.currentValue);
  const depthValue = pending?.effort || (hasSession ? depth?.currentValue : selected()?.settings?.reasoningEffort || depth?.currentValue);
  $('#current-effort').textContent = `· ${effortNames[depthValue] || (depthValue && depthValue !== 'default' ? depthValue : '深度待确认')}`;
  $('#current-effort').title = pending?.effort ? '待当前任务结束后生效' : '选择思维深度';
  $('#current-effort').disabled = (state.busy && !state.replyPending && !state.compacting) || (!hasSession && selected()?.status !== 'running');
  // Without a session the list comes from the profile catalog. A running profile can open the picker, which re-requests the catalog when the list is still empty.
  $('#current-model').disabled = !hasSession && selected()?.status !== 'running';
  $('#compact-button').disabled = !hasSession || selected()?.status !== 'running' || !supports('compact');
  const percentage = hasSession ? state.contextUsage : null;
  const showEstimatedPercentage = state.contextDetails?.percentageEstimated && state.contextDetails?.source !== 'deepseek';
  $('#context-usage').innerHTML = percentage == null ? '上下文 —' : `上下文 <strong class="context-percentage">${showEstimatedPercentage ? '≈' : ''}${percentage.toFixed(1)}%</strong>`;
  const context = hasSession ? state.contextDetails : null;
  $('#context-usage').title = selected()?.provider === 'ccr'
    ? percentage == null ? '等待 CLI 上报上下文用量' : `已用 ${percentage.toFixed(1)}% · 剩余 ${(100 - percentage).toFixed(1)}%`
    : contextTooltip(context);
  $('#context-usage').classList.toggle('usage-high', percentage >= 80);
}
let quietMode = browserPreference('quiet') === 'true';
const conversationView = createConversationView({
  annotations,
  quiet: () => quietMode,
  state,
  selected,
  renderQueue: () => renderQueue(),
  isCompacting: () => state.compacting,
  compactElapsed,
  aiMarker,
  icon,
  esc,
});
const { renderMessages, scheduleMessageRender } = conversationView;
function syncQuietToggle() {
  const button = $('#quiet-toggle');
  const label = quietMode ? '关闭安静模式' : '开启安静模式';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-pressed', String(quietMode));
  button.querySelector('use').setAttribute('href', '/icons.svg#' + (quietMode ? 'bell-off' : 'bell'));
}
syncQuietToggle();
$('#quiet-toggle').onclick = () => {
  quietMode = !quietMode; rememberBrowserPreference('quiet', quietMode); syncQuietToggle(); renderMessages();
};
function replayHistory(events) { conversationView.replayHistory(events, handleUpdate); }
function renderCommands() { $('#command-options').innerHTML = state.commands.map(c => `<button class="command-option" data-command="${esc(c.name)}"><b class="command-name">${esc(c.name)}</b><span class="command-description" title="${esc(c.description || '')}">${esc(c.description || '')}</span></button>`).join(''); $('#command-options').querySelectorAll('.command-option').forEach(b => b.onclick = () => { if (b.dataset.command === '/model') { $('#command-menu').classList.add('hidden'); openModels(); return; } $('#prompt-input').value = b.dataset.command + ' '; $('#prompt-input').dispatchEvent(new Event('input', { bubbles: true })); $('#prompt-input').focus(); $('#command-menu').classList.add('hidden'); }); }
const { showPermission, showExternalUrl } = createAgentRequests();
const { refresh } = createStartup({ acceptInit, activityFor, connectEvents: item => connectEvents(item), ensureConnected, loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected, state, syncFocusEvents });
const { openCreate, closeCreate } = createProfilesController({ state, selected: focused, focusAccount, resources, selectInstance, render, clearChatWork: (...args) => clearChatWork(...args), refresh, copyCliCommand });
async function connectSelected() {
  const item = selected();
  if (!item) return;
  try { await loadSession(item.sessionId); } catch (error) { toast(error); }
  if (selected() === item) void refreshCredits();
}
$('#start-button').onclick = connectSelected;
$('#connect-button').onclick = async () => {
  const item = focused();
  if (!item) return;
  if (item.id === state.selected) return connectSelected();
  await ensureConnected(item); renderAccountStatus(); renderList();
};
$('#stop-button').onclick = () => disconnectProfile(focused());
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const input = document.createElement('textarea'); input.value = text; document.body.append(input); input.select();
      const copied = document.execCommand('copy'); input.remove(); if (!copied) throw new Error('copy failed');
    }
    return true;
  } catch { toast('浏览器未允许复制，请选中内容手动复制'); return false; }
}
$('#copy-login').onclick = () => copyText($('#login-link').href);
$('#copy-code').onclick = () => copyText($('#login-code').textContent);
const { renderChatTarget, maybeAutoSwitch } = createAccountSwitching({ state, selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, loadSession, renderList, renderSessions, selectInstance, tabKey, tabOrder, saveTabOrder, carryNewDraft: (...args) => carryNewDraft(...args), clearChatWork: (...args) => clearChatWork(...args) });
$('#clear-chat').onclick = async () => {
  if (state.busy || state.queueDraining) return toast('请等待当前任务完成');
  const item = selected();
  const button = $('#clear-chat');
  if (!item?.sessionId || button.classList.contains('is-working')) return;
  // Show the emptied chat at once; the button breathes until the new session is ready.
  const previousSessionId = item.sessionId, previousMessages = state.messages;
  button.classList.add('is-working'); button.setAttribute('aria-busy', 'true');
  state.messages = []; renderMessages();
  try {
    if (await ensureConnected(item) && selected() === item) await executePrompt('/clear', true);
  } finally {
    button.classList.remove('is-working'); button.removeAttribute('aria-busy');
    // Nothing was cleared (failure or refusal): bring the conversation back.
    if (selected() === item && item.sessionId === previousSessionId && state.messages !== previousMessages && !state.messages.length) { state.messages = previousMessages; renderMessages(); }
  }
};
$('#command-toggle').onclick = () => $('#command-menu').classList.toggle('hidden'); document.addEventListener('click', e => { if (!e.target.closest('#command-menu') && !e.target.closest('#command-toggle')) $('#command-menu').classList.add('hidden'); });


$('#composer-defaults').onclick = async () => {
  const button = $('#composer-defaults');
  button.disabled = true;
  try { await composerDefaults.reset(); }
  catch (error) { toast(error, { prefix: '重置失败：', suffix: '' }); }
  finally { renderUsage(); }
};


const sessionTools = createSessionTools({ $, toast, selected });
const { pauseQueue, executePrompt, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, renderQueue, ensureSession, acceptQueueSnapshot, drainQueue } = createPrompting({
  annotations, state, selected, activityFor, resources, composerDefaults, compression, acceptInit, acceptSession, cancelReply, changeModel, compressionKey, openModels, refreshCredits, replayHistory, sessionDialogScope, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, supports, focusPromptInput, applyCreatedSession, renderSessions, conversationScope, sessionTools,
});
const { connectEvents } = createSessionEvents({ acceptUsage, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshCredits, refreshProfileModels, rememberActiveTab, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, state });
function applyCreatedSession(item, data, activate = true) {
  const entry = data.entry || { sessionId: data.sessionId, title: `会话 ${1 + Math.max(0, ...state.instances.flatMap(profile => (profile.conversations || []).map(row => Number(/^会话 (\d+)$/.exec(row.title || '')?.[1]) || 0)))}`, cwd: data.session.cwd, createdAt: new Date().toISOString(), session: data.session };
  if (entry.workState) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState);
  item.conversations ||= [];
  if (!item.conversations.some(c => c.sessionId === entry.sessionId)) item.conversations.push(entry);
  // /clear deletes the old conversation; the new tab takes its place.
  if (data.previousSessionId && data.previousSessionId !== entry.sessionId) {
    // Carry the unsent draft into the replacement conversation, including edits made while clearing.
    if (state.selected === item.id && item.sessionId === data.previousSessionId) {
      saveDraft();
      resources.set(`${item.id}:${entry.sessionId}`, { draft: $('#prompt-input').value });
    }
    saveTabOrder(tabOrder().map(key => key === tabKey(item.id, data.previousSessionId) ? tabKey(item.id, entry.sessionId) : key));
    item.conversations = item.conversations.filter(c => c.sessionId !== data.previousSessionId);
  }
  if (!activate) { renderSessions(); return; }
  conversationScope.invalidate();
  if (state.selected === item.id) {
    migrateNewDraft(item, data.sessionId);
    sessionTools.migrateNewSession(item.id, data.sessionId);
  }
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
  const creatingContent = document.createElement('div');
  const creatingLabel = document.createElement('p'); creatingLabel.textContent = '创建中…';
  const abortCreate = document.createElement('button'); abortCreate.className = 'text-button'; abortCreate.type = 'button'; abortCreate.textContent = '取消并断开';
  let creationAborted = false;
  abortCreate.onclick = () => { creationAborted = true; overlay.remove(); void disconnectProfile(item); };
  creatingContent.append(creatingLabel, abortCreate);
  overlay.append(creatingContent);
  panel.append(overlay);
  let creationFailed = false;
  const releaseCreation = () => { if (!creationFailed) overlay.remove(); };
  const failCreation = error => {
    if (creationAborted) { overlay.remove(); return; }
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
// The account page opens on the chat's own account.
const closeAccounts = () => $('#accounts-modal').classList.add('hidden');
setupChannels({ $, toast });
$('#account-open').addEventListener('click', () => { focusAccount(null); $('#accounts-modal').classList.remove('hidden'); });
$('#accounts-close').onclick = closeAccounts;
$('#accounts-modal .modal-backdrop').onclick = closeAccounts;
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !document.querySelector('.modal:not(.hidden):not(#accounts-modal)')) closeAccounts(); });
$('#session-cwd').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!$('#session-create').disabled) $('#session-create').click(); } };
for (const [button, target, chat] of [['#open-workspace', 'workspace'], ['#workspace-directory-shortcut', 'workspace'], ['#open-session-directory', 'session'], ['#session-directory-shortcut', 'session', true]]) {
  $(button).onclick = async () => {
    const item = chat ? selected() : focused(); if (!item || (target === 'session' && !item.sessionId)) return;
    try { await api(`/api/instances/${item.id}/open-directory`, 'POST', { target, sessionId: item.sessionId }); }
    catch (e) { toast(e); }
  };
}
async function copyCliCommand(login = false) {
  const item = focused();
  const cwd = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  try {
  const { binary, env: serverEnv, args = [], unsetEnv = [] } = await api('/api/cli-command', 'POST', { id: item.id, login });
  // The server decides whether HOME is the real user home or the account directory.
  const { APPDATA, LOCALAPPDATA, ...env } = serverEnv;
  if (item.platform === 'win32') {
    const ps = value => "'" + value.replaceAll("'", "''") + "'";
    const windowsEnv = { ...env, APPDATA, LOCALAPPDATA };
    const unset = unsetEnv.map(key => `Remove-Item -LiteralPath ${ps('Env:' + key)} -ErrorAction SilentlyContinue; `).join('');
    if (await copyText(`Set-Location -LiteralPath ${ps(cwd)}; ${unset}${Object.entries(windowsEnv).map(([k,v]) => `$env:${k}=${ps(v)}`).join('; ')}; $env:PATH=${ps(binary.slice(0, Math.max(binary.lastIndexOf('\\'), binary.lastIndexOf('/'))))}+[IO.Path]::PathSeparator+$env:PATH; & ${[binary, ...args].map(ps).join(' ')}`) && login) toast('登录命令已复制，请在终端运行');
    return;
  }
  if (await copyText(`cd -- ${quote(cwd)} && env ${unsetEnv.map(key => `-u ${quote(key)} `).join('')}${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} PATH=${quote(binary.includes('/') ? binary.slice(0, binary.lastIndexOf('/')) : '.')}:"$PATH" ${[binary, ...args].map(quote).join(' ')}`) && login) toast('登录命令已复制，请在终端运行');
  } catch (e) { toast(e); }
}
$('#copy-cli').onclick = () => copyCliCommand();
initSessionRename({ selected, renderSessions });
({ archiveSessionTab } = createHistoryController({ openSessionTab: (...args) => openSessionTab(...args), state, selected, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, clearChatWork }));


bindDirectoryDrop('#import-path-label', '#field-import', '#modal-error');
bindDirectoryDrop('#session-path-label', '#session-cwd', '#session-error');

$('#import-account').onclick = () => openCreate(focused(), true);

bindSortable('#instance-list', '.instance-item', async ids => {
  const byId = new Map(state.instances.map(item => [item.id, item]));
  state.instances = ids.map(id => byId.get(id)).filter(Boolean);
  try { await api('/api/order/instances', 'PUT', { ids }); }
  catch (error) { toast(error, { prefix: '配置排序保存失败：', suffix: '' }); await refresh().catch(e => toast(e)); }
});
bindSortable('#session-tabs', '.session-tab', keys => { saveTabOrder(keys); const box = $('#session-tabs'); box._html = null; renderSessionTabs(); }, { handle: null });

$('#config-import').onclick = () => { $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden'); $('#field-import').focus(); };
$('#config-login').onclick = () => { closeCreate(); $('#resource-settings').open = true; $('#login-button').click(); };


// Initialize listeners before loading state; async rendering uses the same controllers.
const { refreshProxyExit } = initProxy({ selected: focused, render });
initSettings({ onProfilesImported: refresh });
initLayout();
refresh().catch(e => toast(e));

window.addEventListener('pagehide', () => { state.source?.close(); state.source = null; });
window.addEventListener('pageshow', event => { if (event.persisted) { void refresh().catch(e => toast(e)); } });

initSelects();

const slashSearch = initSlashSearch({ input: $('#prompt-input'), commands: () => cliCommands({ provider: selected()?.provider, compact: supports('compact'), modes: state.modes, advertised: state.advertisedCommands }), providerName: () => providerFor(selected()).name });
initPromptFiles({ selected, ensureSession, insertAttachment, replaceAttachment, imageResizeEnabled: item => sessionImageResize(item, resources.get(`${item.id}:${item.sessionId}`)) });

initTooltips();
