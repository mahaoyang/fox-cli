import { agentFeatureMethod } from '../shared/policies/agent-features.js';
import { createProfileModelCatalog } from './features/models/profile-catalog.js';
import { createSessionResultHandler } from './features/session/session-result.js';
import { createContextState, createModelUsage } from './features/session/model-usage.js';
import { createConnectionController } from './features/session/connection.js';
import { createTaskControls } from './features/session/task-controls.js';
import { bindSessionCreation } from './features/session/creation.js';
import { createFocusedProfileEvents } from './features/profiles/focus-events.js';
import { initAttachmentLibrary } from './modules/attachment-library.js';
import { createAnnotationDrafts } from './modules/annotation-drafts.js';
import { createComposerFocus } from './features/composer/focus.js';
import { createComposerDefaults } from './features/composer/defaults.js';
import { createModelsController } from './features/models/controller.js';
import { createProfilesController } from './features/profiles/controller.js';
import { createHistoryController } from './features/history/controller.js';
import { createAccountSwitching } from './features/accounts/switching.js';
import { createCompressionSettings } from './features/composer/compression-settings.js';
import { createSessionTabs } from './features/session/tabs.js';
import { createPrompting } from './features/composer/prompting.js';
import { createSessionEvents } from './features/session/events.js';
import { createLogin } from './features/accounts/login.js';
import { createAgentRequests } from './features/session/agent-requests.js';
import { createStartup } from './features/session/startup.js';
import { createSessionLoading } from './features/session/loading.js';
import { createAccountPanel } from './features/accounts/panel.js';
import { createViewScope } from './modules/view-scope.js';
import { createSessionActivity } from './modules/session-activity.js';
import { bindLocalPaths } from './modules/local-paths.js';
import { bindTranscriptCopy } from './modules/prompt-clipboard.js';
import { initTooltips } from './modules/hover-cards.js';
import { sessionImageResize } from '../shared/policies/settings.js';
import { settingSwitches } from './modules/setting-schema.js';
import { connectionStatus, clearConnection } from './modules/connection-state.js';
import { configureNotifications, syncNotificationScope } from './modules/notifications.js';
import { cliCommands, initSlashSearch } from './modules/slash-commands.js';
import { initPromptEditor } from './modules/prompt-editor.js';
import { initPromptFiles } from './modules/prompt-files.js';
import { initSessionRename } from './modules/session-ui.js';
import { calibrateFontMetrics } from './modules/ui-metrics.js';
calibrateFontMetrics();
document.fonts?.ready?.then(() => calibrateFontMetrics());
import { createResourceState } from './modules/resource-state.js';
import { providerFor } from '../shared/policies/providers.js';
import { createConversationView } from './modules/conversation-view.js';
import { bindDirectoryDrop } from './modules/directories.js';
import { initSelects } from './modules/select.js';
import { statusTone, aiMarker } from './modules/indicators.js';
import { $, icon, esc, toast, dismissToast } from './modules/ui.js';
import { loadComponents } from './components/index.js';
import { createSessionTools } from './modules/session-tools.js';
import { api } from './modules/api.js';
import { initLayout } from './modules/layout.js';
import { bindSortable } from './modules/sortable.js';
import { initSettings } from './modules/settings.js';
import { initProxy } from './modules/proxy.js';
import { browserPreference, rememberBrowserPreference } from './modules/preferences.js';
import { createTranscriptEventHandler } from './features/session/transcript-events.js';
// Begin the local state read while optional components load. Its result is
// applied only after the UI controllers and event listeners are initialized.
const firstState = api('/api/state').then(data => ({ data }), error => ({ error }));
const components = await loadComponents();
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

const { entries: sessionActivity, activityFor, release: releaseActivity } = createSessionActivity(state, () => queueKey() || `${state.selected}:@new`);
const accountScope = createViewScope(() => focused()?.id);
const conversationScope = createViewScope(() => `${state.selected}:${selected()?.sessionId}`);
const historyScope = createViewScope(() => state.selected);
const sessionDialogScope = createViewScope(() => state.selected);
// Context counters are cached per session/model so tab switches need no CLI request.
const { currentModel, setContextUsage, restoreContextUsage, setConfigOptions } = createContextState({ state, selected });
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

function supports(feature) { return !!agentFeatureMethod(state.initialized, feature, selected()?.provider); }
function selected() { return state.instances.find(x => x.id === state.selected); }
// Account focus belongs to the account panel only. It never changes the chat's account.
function focused() { return state.instances.find(x => x.id === state.focus) || selected(); }
const { loginInfo, restoreLogin, resetLogin, showLogin } = createLogin({ focused });
function focusAccount(id) {
  state.focus = id && id !== state.selected ? id : null;
  $('#connection-error').classList.add('hidden');
  resetLogin(); restoreLogin(); renderList(); renderAccount(); syncFocusEvents();
}
const syncFocusedProfileEvents = createFocusedProfileEvents({
  state, focused, renderAccountStatus, renderList: () => renderList(), loginInfo, showLogin, resetLogin,
});
function syncFocusEvents() {
  accountScope.invalidate();
  closeProxy();
  syncFocusedProfileEvents();
}
bindLocalPaths({ selected, api, toast });
bindTranscriptCopy();
initAttachmentLibrary({ sessionId: () => selected()?.sessionId, legacyFiles: sid => state.instances.flatMap(item => item.conversations || []).find(entry => entry.sessionId === sid)?.files });
const { disconnectProfile, renderCancelReply, cancelReply, stopGenerations, stoppingProfiles } = createTaskControls({
  state, selected, focused, sessionActivity, activityFor, queueKey: () => queueKey(),
  connectionStatus, clearConnection: id => clearConnection(id), render, renderMessages: (...args) => renderMessages(...args),
  renderAccountStatus, renderList: () => renderList(), conversationScope,
});
function updateSessionDot() { const item = selected(); const dot = $('.live-dot'); const active = item?.status === 'running' && !!item.sessionId; dot.dataset.state = active ? 'connected' : 'idle'; dot.title = active ? '会话已连接' : '无活动会话'; }
function updateConnectionGate() {
  const item = selected();
  const failed = connectionStatus(item) === 'error';
  if (failed && $('.chat-panel').classList.contains('chat-fullscreen')) $('#chat-fullscreen').click();
  $('.session-layout').inert = !!failed;
  $('.session-surface').classList.toggle('is-disconnected', !!failed);
  $('.session-connect-overlay').classList.toggle('hidden', !failed);
  $('#start-button').textContent = '重试连接';
}
const { modelChoices, refreshProfileModels } = createProfileModelCatalog({
  state, conversationScope, setConfigOptions, rebuildCommands, openModels: () => openModels(),
});
const { ensureConnected } = createConnectionController({
  state, focused, stopGenerations, conversationScope, accountScope, render, renderAccount: () => renderAccount(),
  refreshCredits: (...args) => refreshCredits(...args), acceptInit, acceptSession,
  hasSessionLoad: id => hasSessionLoad(id), refreshProfileModels,
});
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
const { renderList, renderAccount, renderAccountStats } = createAccountPanel({ accountUsage: components.accountUsage, state, focused, focusAccount, accountScope, refreshProxyExit: item => refreshProxyExit(item), renderAccountStatus, refreshCredits: (...args) => refreshCredits(...args), render });
function render() {
  syncSelectedUsage?.();
  renderList(); renderAccount(); const item = selected();
  if (!item) { $('#top-instance').textContent = '选择配置'; $('#session-directory-shortcut').title = ''; $('#session-directory-shortcut').disabled = true; renderMessages(); return; }
  $('#top-instance').textContent = item.name; setStatus(item.status);
  renderSessions(); renderMessages(); renderUsage(); renderCancelReply();
}
let archiveSessionTab = () => {};
const { tabKey, tabOrder, saveTabOrder, renderSessionTabs, openSessionTab } = createSessionTabs({ state, selectInstance: (...args) => selectInstance(...args), loadSession: (...args) => loadSession(...args), archiveSessionTab: (...args) => archiveSessionTab(...args), switchLinkedTab: (...args) => switchLinkedTab(...args) });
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
const { hasEarlierHistory, loadEarlierHistory, replaceHistory, currentHistoryVersion, sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession } = createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions: (...args) => applyPendingModelOptions(...args), connectEvents: (...args) => connectEvents(...args), conversationScope, drainQueue: (...args) => drainQueue(...args), ensureConnected, historyScope, persistChatWork: (...args) => persistChatWork(...args), refreshCredits: (...args) => refreshCredits(...args), refreshProfileModels: (...args) => refreshProfileModels(...args), rememberActiveTab, render, renderCreditPlaceholder: (...args) => renderCreditPlaceholder(...args), renderMessages: (...args) => renderMessages(...args), renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading: () => conversationView.showHistoryLoading(), closeSlashSearch: () => slashSearch.close(), state, syncFocusEvents });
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
  state.advertisedCommands = session?.availableCommands || [];
  state.modes = session?.modes?.availableModes || []; rebuildCommands();
  $('#model-modal').classList.add('hidden');
}
const { syncSelectedUsage, renderSessionUsage, renderCreditPlaceholder = () => {}, refreshCredits = async () => {}, bindEvents: bindAccountEvents } = components.mountUsage({ state, selected, currentModel: composerModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch: item => maybeAutoSwitch(item) }) ?? {};
const composerDefaults = createComposerDefaults({ state, selected, resources, render: () => { syncCompressionSettings(); renderUsage(); } });
const compression = createCompressionSettings({ state, selected, resources, composerDefaults });
const { compactElapsed, syncCompressionSettings, compressionKey } = compression;
const { modelRate, pendingModelOptions, applyPendingModelOptions, openModels, changeModel } = createModelsController({ state, selected, conversationScope, resources, queueKey: () => queueKey(), activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, pricing: components.pricing, ensureSession: (...args) => ensureSession(...args), rememberDefaults: composerDefaults.remember });
const modelUsage = createModelUsage({
  $, state, selected, modelChoices, supports, pendingModelOptions: () => pendingModelOptions(),
  modelRate: model => modelRate(model), renderChatTarget: () => renderChatTarget(),
  renderCreditPlaceholder: () => renderCreditPlaceholder(),
});
function composerModel() { return modelUsage.composerModel(); }
function renderUsage() { modelUsage.render(); }
let quietMode = browserPreference('quiet') === 'true';
const conversationView = createConversationView({
  syncConversationExtensions: components.mountConversation({ selected, annotations }),
  renderSessionUsage,
  hasEarlierHistory,
  loadEarlierHistory,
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
const handleUpdate = createTranscriptEventHandler({
  state, selected, currentModel, setContextUsage, renderUsage,
  rebuildCommands, setConfigOptions, isReplayingHistory: () => conversationView.isReplayingHistory,
  openModels, activityFor, scheduleMessageRender,
});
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
function replayHistory(events, options) { conversationView.replayHistory(events, handleUpdate, options); }
function renderCommands() { $('#command-options').innerHTML = state.commands.map(c => `<button class="command-option" data-command="${esc(c.name)}"><b class="command-name">${esc(c.name)}</b><span class="command-description" title="${esc(c.description || '')}">${esc(c.description || '')}</span></button>`).join(''); $('#command-options').querySelectorAll('.command-option').forEach(b => b.onclick = () => { if (b.dataset.command === '/model') { $('#command-menu').classList.add('hidden'); openModels(); return; } $('#prompt-input').value = b.dataset.command + ' '; $('#prompt-input').dispatchEvent(new Event('input', { bubbles: true })); $('#prompt-input').focus(); $('#command-menu').classList.add('hidden'); }); }
const { showPermission, dismissPermission, showExternalUrl } = createAgentRequests();
const { refresh } = createStartup({ readAccountUsage: components.accountUsage?.read, acceptInit, activityFor, conversationScope, loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected, state, syncFocusEvents });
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
const { renderChatTarget, maybeAutoSwitch, switchLinkedTab } = createAccountSwitching({ renderAccountUsage: components.accountUsage?.row, readAccountUsage: components.accountUsage?.read, state, selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, loadSession, renderList, renderSessions, selectInstance, tabKey, tabOrder, saveTabOrder, carryNewDraft: (...args) => carryNewDraft(...args), clearChatWork: (...args) => clearChatWork(...args) });
$('#clear-chat').onclick = async () => {
  if (state.busy || state.queueDraining) return toast('请等待当前任务完成');
  const item = selected();
  const button = $('#clear-chat');
  if (!item?.sessionId || button.classList.contains('is-working')) return;
  // Show the emptied chat at once; the button breathes until the new session is ready.
  const current = conversationScope.capture(), previousMessages = state.messages;
  button.classList.add('is-working'); button.setAttribute('aria-busy', 'true');
  state.messages = []; renderMessages();
  try {
    if (await ensureConnected(item) && current()) await executePrompt('/clear', true);
  } finally {
    button.classList.remove('is-working'); button.removeAttribute('aria-busy');
    // Nothing was cleared (failure or refusal): bring the conversation back.
    if (current() && state.messages !== previousMessages && !state.messages.length) { state.messages = previousMessages; renderMessages(); }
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


const sessionTools = createSessionTools({ $, toast, selected, bindMountContext: components.bindMountContext && (options => components.bindMountContext({ $, toast, ...options, captureView: () => conversationScope.capture(),
  isBusy: () => state.replyPending || state.busy || state.compacting || hasQueued(),
})) });
const { pauseQueue, executePrompt, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued, renderQueue, ensureSession, acceptQueueSnapshot, drainQueue } = createPrompting({
  annotations, state, selected, activityFor, resources, composerDefaults, compression, acceptInit, acceptSession, cancelReply, changeModel, compressionKey, openModels, refreshCredits, replaceHistory, currentHistoryVersion, sessionDialogScope, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, supports, focusPromptInput, applyCreatedSession: (...args) => applyCreatedSession(...args), renderSessions, conversationScope, sessionTools,
});
const applyCreatedSession = createSessionResultHandler({
  $, state, resources, saveDraft, saveTabOrder, tabOrder, tabKey, renderSessions,
  conversationScope, migrateNewDraft, sessionTools, persistChatWork, rememberActiveTab,
  acceptSession, renderMessages,
});
function bindProfileExtensions(item, onEvent) {
  components.bindConversationEvents?.(item, onEvent);
  bindAccountEvents?.(item, onEvent);
}
const { connectEvents } = createSessionEvents({ bindProfileExtensions, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, conversationScope, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshProfileModels, rememberActiveTab, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, replaceHistory, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, dismissPermission, state });
bindSessionCreation({ selected, conversationScope, sessionDialogScope, disconnectProfile, composerDefaults, ensureConnected, applyCreatedSession, focusPromptInput, sessionTools });
// The account page opens on the chat's own account.
const closeAccounts = () => $('#accounts-modal').classList.add('hidden');
components.initialize({ $, toast });
$('#account-open').addEventListener('click', () => { focusAccount(null); $('#accounts-modal').classList.remove('hidden'); });
$('#accounts-close').onclick = closeAccounts;
$('#accounts-modal .modal-backdrop').onclick = closeAccounts;
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !document.querySelector('.modal:not(.hidden):not(#accounts-modal)')) closeAccounts(); });
$('#session-cwd').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!$('#session-create').disabled) $('#session-create').click(); } };
for (const [button, target, chat] of [['#open-workspace', 'workspace'], ['#workspace-directory-shortcut', 'workspace'], ['#open-session-directory', 'session'], ['#session-directory-shortcut', 'session', true]]) {
  $(button).onclick = async () => {
    const item = chat ? selected() : focused(); if (!item || (target === 'session' && !item.sessionId)) return;
    const current = (chat ? conversationScope : accountScope).capture();
    try { await api(`/api/instances/${item.id}/open-directory`, 'POST', { target, sessionId: item.sessionId }); }
    catch (e) { if (current()) toast(e); }
  };
}
async function copyCliCommand(login = false) {
  const item = focused();
  if (!item) return;
  const current = accountScope.latest('cli-command');
  const cwd = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  try {
  const { binary, env: serverEnv, args = [], unsetEnv = [] } = await api('/api/cli-command', 'POST', { id: item.id, login });
  if (!current()) return;
  // The server decides whether HOME is the real user home or the account directory.
  const { APPDATA, LOCALAPPDATA, ...env } = serverEnv;
  if (item.platform === 'win32') {
    const ps = value => "'" + value.replaceAll("'", "''") + "'";
    const windowsEnv = { ...env, APPDATA, LOCALAPPDATA };
    const unset = unsetEnv.map(key => `Remove-Item -LiteralPath ${ps('Env:' + key)} -ErrorAction SilentlyContinue; `).join('');
    if (await copyText(`Set-Location -LiteralPath ${ps(cwd)}; ${unset}${Object.entries(windowsEnv).map(([k,v]) => `$env:${k}=${ps(v)}`).join('; ')}; $env:PATH=${ps(binary.slice(0, Math.max(binary.lastIndexOf('\\'), binary.lastIndexOf('/'))))}+[IO.Path]::PathSeparator+$env:PATH; & ${[binary, ...args].map(ps).join(' ')}`) && login && current()) toast('登录命令已复制，请在终端运行');
    return;
  }
  if (await copyText(`cd -- ${quote(cwd)} && env ${unsetEnv.map(key => `-u ${quote(key)} `).join('')}${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} PATH=${quote(binary.includes('/') ? binary.slice(0, binary.lastIndexOf('/')) : '.')}:"$PATH" ${[binary, ...args].map(quote).join(' ')}`) && login && current()) toast('登录命令已复制，请在终端运行');
  } catch (e) { if (current()) toast(e); }
}
$('#copy-cli').onclick = () => copyCliCommand();
initSessionRename({ selected, renderSessions, conversationScope });
({ archiveSessionTab } = createHistoryController({ openSessionTab: (...args) => openSessionTab(...args), state, selected, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, releaseActivity, clearChatWork }));


bindDirectoryDrop('#import-path-label', '#field-import', '#modal-error');
bindDirectoryDrop('#session-path-label', '#session-cwd', '#session-error');

$('#import-account').onclick = () => openCreate(focused(), true);

bindSortable('#instance-list', '.instance-item', async ids => {
  const byId = new Map(state.instances.map(item => [item.id, item]));
  state.instances = ids.map(id => byId.get(id)).filter(Boolean);
  try { await api('/api/order/instances', 'PUT', { ids }); }
  catch (error) { toast(error, { prefix: '配置排序保存失败：', suffix: '' }); await refresh().catch(e => toast(e)); }
}, { onSettled: renderList });
bindSortable('#session-tabs', '.session-tab', keys => { saveTabOrder(keys); const box = $('#session-tabs'); box._html = null; renderSessionTabs(); }, { handle: null });

$('#config-import').onclick = () => { $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden'); $('#field-import').focus(); };
$('#config-login').onclick = () => { closeCreate(); $('#resource-settings').open = true; $('#login-button').click(); };


// Initialize listeners before loading state; async rendering uses the same controllers.
const { refreshProxyExit, closeProxy } = initProxy({ selected: focused, render });
initSettings({ onProfilesImported: refresh });
initLayout();
refresh({ firstState, onHistoryReady: window.foxDesktopStartup?.workspaceReady }).catch(e => toast(e));

window.addEventListener('pagehide', () => { state.source?.close(); state.source = null; });
window.addEventListener('pageshow', event => { if (event.persisted) { void refresh().catch(e => toast(e)); } });

initSelects();

const slashSearch = initSlashSearch({ input: $('#prompt-input'), commands: () => cliCommands({ provider: selected()?.provider, compact: supports('compact'), modes: state.modes, advertised: state.advertisedCommands }), providerName: () => providerFor(selected()).name });
initPromptFiles({ selected, ensureSession, insertAttachment, replaceAttachment, imageResizeEnabled: item => sessionImageResize(item, resources.get(`${item.id}:${item.sessionId}`)) });

initTooltips();
