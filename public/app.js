import { agentFeatureMethod, currentAgentSession } from '../shared/policies/agent-features.js';
import { providerFor } from '../shared/policies/providers.js';
import { api } from './core/api.js';
import { connectionStatus, clearConnection } from './core/connection-state.js';
import { configureNotifications, syncNotificationScope } from './core/notifications.js';
import { createResourceState } from './core/resource-state.js';
import { createSessionActivity } from './core/session-activity.js';
import { createViewScope } from './core/view-scope.js';
import { bindDirectoryDrop } from './ui/directory-drop.js';
import { $, icon, esc, toast, dismissToast } from './ui/dom.js';
import { initTooltips } from './ui/hover-cards.js';
import { aiMarker } from './ui/indicators.js';
import { calibrateFontMetrics } from './ui/metrics.js';
import { initSelects } from './ui/select.js';
import { createAnnotationDrafts } from './features/composer/annotation-drafts.js';
import { initAttachmentLibrary } from './features/composer/attachment-library.js';
import { createCommandMenu } from './features/composer/command-menu.js';
import { createCompressionSettings } from './features/composer/compression-settings.js';
import { createComposerDefaults } from './features/composer/defaults.js';
import { createComposerFocus } from './features/composer/focus.js';
import { bindTranscriptCopy } from './features/composer/prompt-clipboard.js';
import { initPromptEditor } from './features/composer/prompt-editor.js';
import { initPromptFiles } from './features/composer/prompt-files.js';
import { createPrompting } from './features/composer/prompting.js';
import { createSessionTools } from './features/composer/session-tools.js';
import { cliCommands, initSlashSearch } from './features/composer/slash-commands.js';
import { createConversationView } from './features/conversation/conversation-view.js';
import { bindLocalPaths } from './features/conversation/local-paths.js';
import { createContextState, createModelUsage } from './features/conversation/model-usage.js';
import { createQuietMode } from './features/conversation/quiet-mode.js';
import { createTranscriptEventHandler } from './features/conversation/transcript-events.js';
import { createHistoryController } from './features/history/controller.js';
import { createModelsController } from './features/models/controller.js';
import { createProfileModelCatalog } from './features/models/profile-catalog.js';
import { initLayout } from './features/navigation/layout.js';
import { initSessionRename } from './features/navigation/session-rename.js';
import { createAccountSwitching } from './features/navigation/switching.js';
import { tabKey } from './features/navigation/tab-layout.js';
import { createTabPreferences } from './features/navigation/tab-preferences.js';
import { createSessionTabs } from './features/navigation/tabs.js';
import { createAccountPanel } from './features/profiles/account-panel.js';
import { bindAccountDialog, createAccountStatus } from './features/profiles/account-status.js';
import { bindProfileActions, createCliCommandCopy } from './features/profiles/actions.js';
import { createProfilesController } from './features/profiles/controller.js';
import { createFocusedProfileEvents } from './features/profiles/focus-events.js';
import { createLogin } from './features/profiles/login.js';
import { bindNavigationOrder } from './features/profiles/navigation-order.js';
import { initProxy } from './features/profiles/proxy.js';
import { createAgentRequests } from './features/session/agent-requests.js';
import { createClearConversation } from './features/session/clear.js';
import { createConnectionController } from './features/session/connection.js';
import { bindSessionCreation } from './features/session/creation.js';
import { createSessionEvents } from './features/session/events.js';
import { createSessionLoading } from './features/session/loading.js';
import { createSessionResultHandler } from './features/session/session-result.js';
import { createStartup } from './features/session/startup.js';
import { createSessionStatus } from './features/session/status.js';
import { createTaskControls } from './features/session/task-controls.js';
import { settingSwitches } from './features/settings/setting-schema.js';
import { initSettings } from './features/settings/settings.js';
import { loadComponents } from './components/index.js';

calibrateFontMetrics();
document.fonts?.ready?.then(() => calibrateFontMetrics());
initTooltips();
// Begin the local state read while optional components load. Its result is
// applied only after the UI controllers and event listeners are initialized.
const firstState = api('/api/state').then(data => ({ data }), error => ({ error }));
const components = await loadComponents();
$('#session-switches').innerHTML = settingSwitches({}, {level:'session', ids:{trustAllTools:'session-trust-tools',autoCompact:'session-auto'}});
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
  el.textContent = activityFor(queueKey() || `${state.selected}:@new`).saveError || (state.conversationWriteError ? `会话保存失败 · ${state.conversationWriteError}` : '');
  el.classList.toggle('hidden', !el.textContent);
}
const { tabLayout, restoreActiveTab, saveActiveTab } = createTabPreferences(state);
function rememberActiveTab() {
  syncNotificationScope();
  saveActiveTab(state.selected, selected()?.sessionId || null);
}
const { focus: focusPromptInput } = createComposerFocus({
  input: $('#prompt-input'),
  root: $('.composer'),
  surfaces: ['#model-menu', '#effort-menu', '#target-menu', '#compact-threshold'].map(selector => $(selector)),
});

function supports(feature) { return !!agentFeatureMethod(state.initialized, feature, selected()?.provider, currentAgentSession(selected())); }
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
  state, focused, renderAccountStatus: () => renderAccountStatus(), renderList: () => renderList(), loginInfo, showLogin, resetLogin,
});
function syncFocusEvents() {
  accountScope.invalidate();
  closeProxy();
  syncFocusedProfileEvents();
}
bindLocalPaths({ selected, api, toast });
initAttachmentLibrary({ sessionId: () => selected()?.sessionId, legacyFiles: sid => state.instances.flatMap(item => item.conversations || []).find(entry => entry.sessionId === sid)?.files });
const { disconnectProfile, renderCancelReply, cancelReply, stopGenerations, stoppingProfiles } = createTaskControls({
  state, selected, focused, sessionActivity, activityFor, queueKey: () => queueKey(),
  connectionStatus, clearConnection: id => clearConnection(id), render, renderMessages: (...args) => renderMessages(...args),
  renderAccountStatus: () => renderAccountStatus(), renderList: () => renderList(), conversationScope,
});
const { renderAccountStatus } = createAccountStatus({ focused, stoppingProfiles });
const { updateSessionDot, updateConnectionGate, setStatus } = createSessionStatus({ selected, renderAccountStatus });
const { modelChoices, refreshProfileModels } = createProfileModelCatalog({
  state, conversationScope, setConfigOptions, rebuildCommands, openModels: () => openModels(),
});
const { ensureConnected } = createConnectionController({
  state, focused, stopGenerations, conversationScope, accountScope, render, renderAccount: () => renderAccount(),
  refreshCredits: (...args) => refreshCredits(...args), acceptInit, acceptSession,
  hasSessionLoad: id => hasSessionLoad(id), refreshProfileModels,
});
const { renderList, renderAccount, renderAccountStats } = createAccountPanel({ accountUsage: components.accountUsage, state, focused, focusAccount, accountScope, refreshProxyExit: item => refreshProxyExit(item), renderAccountStatus, refreshCredits: (...args) => refreshCredits(...args), render });
function render() {
  syncSelectedUsage?.();
  renderList(); renderAccount(); const item = selected();
  if (!item) { $('#top-instance').textContent = '选择配置'; $('#session-directory-shortcut').title = ''; $('#session-directory-shortcut').disabled = true; renderMessages(); return; }
  $('#top-instance').textContent = item.name; setStatus();
  renderSessions(); renderMessages(); renderUsage(); renderCancelReply();
}
let archiveSessionTab = () => {};
const { renderSessionTabs, openSessionTab, connectTabReplies, forgetTabReply } = createSessionTabs({ state, tabLayout, selectInstance: (...args) => selectInstance(...args), loadSession: (...args) => loadSession(...args), archiveSessionTab: (...args) => archiveSessionTab(...args), switchLinkedTab: (...args) => switchLinkedTab(...args) });
function renderSessions() {
  syncDraft();
  sessionTools.syncSession();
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
  updateConnectionGate();
  $('#prompt-input').disabled = !item || item.status === 'error';
  $('#prompt-placeholder').textContent = item?.sessionId ? '输入消息，/ 查看命令' : '输入消息将自动连接并新建会话';
  renderCancelReply();
}
const { hasEarlierHistory, loadEarlierHistory, replaceHistory, currentHistoryVersion, sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession } = createSessionLoading({ acceptInit, acceptSession, applyPendingModelOptions: (...args) => applyPendingModelOptions(...args), connectEvents: (...args) => connectEvents(...args), conversationScope, drainQueue: (...args) => drainQueue(...args), ensureConnected, historyScope, persistChatWork: (...args) => persistChatWork(...args), refreshCredits: (...args) => refreshCredits(...args), refreshProfileModels: (...args) => refreshProfileModels(...args), rememberActiveTab, render, renderCreditPlaceholder: (...args) => renderCreditPlaceholder(...args), renderMessages: (...args) => renderMessages(...args), renderSessions, renderUsage, replayHistory, resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus, showHistoryLoading: () => conversationView.showHistoryLoading(), closeSlashSearch: () => slashSearch.close(), state, syncFocusEvents });
const { renderCommands } = createCommandMenu({ commands: () => state.commands, openModels: () => openModels() });
function availableCommands() {
  return cliCommands({ provider: selected()?.provider, compact: supports('compact'), modes: state.modes, advertised: state.advertisedCommands });
}
function rebuildCommands() {
  state.commands = availableCommands();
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
  document.querySelectorAll('.model-surface').forEach(el => el.classList.add('hidden'));
}
const { syncSelectedUsage, renderSessionUsage, renderCreditPlaceholder = () => {}, refreshCredits = async () => {}, bindEvents: bindAccountEvents } = components.mountUsage({ state, selected, currentModel: composerModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch: item => maybeAutoSwitch(item) }) ?? {};
const composerDefaults = createComposerDefaults({ state, selected, resources, render: () => { syncCompressionSettings(); renderUsage(); } });
const compression = createCompressionSettings({ state, selected, resources, composerDefaults });
const { compactElapsed, syncCompressionSettings } = compression;
const { modelRate, blocked: modelBlocked, pendingModelOptions, applyPendingModelOptions, openModels, changeModel } = createModelsController({ state, selected, conversationScope, resources, queueKey: () => queueKey(), activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, pricing: components.pricing, ensureSession: (...args) => ensureSession(...args), rememberDefaults: composerDefaults.remember });
const modelUsage = createModelUsage({
  $, state, selected, modelChoices, supports, modelBlocked, pendingModelOptions: () => pendingModelOptions(),
  modelRate: model => modelRate(model), renderChatTarget: () => renderChatTarget(),
  renderCreditPlaceholder: () => renderCreditPlaceholder(),
});
function composerModel() { return modelUsage.composerModel(); }
function renderUsage() { modelUsage.render(); }
const quietMode = createQuietMode({ onChange: () => renderMessages() });
bindTranscriptCopy({ includeFolded: () => !quietMode.enabled() });
const conversationView = createConversationView({
  onModelLock(scope) {
    if ((state.modelLock ?? null) === scope) return;
    state.modelLock = scope;
    if (selected()?.provider === 'ccr') document.querySelectorAll('.model-surface').forEach(el => el.classList.add('hidden'));
    renderUsage();
  },
  syncConversationExtensions: components.mountConversation({ selected, annotations }),
  renderSessionUsage,
  hasEarlierHistory,
  loadEarlierHistory,
  quiet: quietMode.enabled,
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
function replayHistory(events, options) { conversationView.replayHistory(events, handleUpdate, options); }
const { showPermission, dismissPermission, showExternalUrl } = createAgentRequests();
const { refresh } = createStartup({ tabLayout, readAccountUsage: components.accountUsage?.read, acceptInit, activityFor, conversationScope, loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected, state, syncFocusEvents });
const copyCliCommand = createCliCommandCopy({ focused, accountScope });
const { openCreate, closeCreate } = createProfilesController({ state, selected: focused, focusAccount, resources, selectInstance, render, clearChatWork: (...args) => clearChatWork(...args), refresh, copyCliCommand });
async function connectSelected() {
  const item = selected();
  if (!item) return;
  try { await loadSession(item.sessionId); } catch (error) { toast(error); }
  if (selected() === item) void refreshCredits();
}
const { renderChatTarget, maybeAutoSwitch, switchLinkedTab } = createAccountSwitching({ renderAccountUsage: components.accountUsage?.row, readAccountUsage: components.accountUsage?.read, state, selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, loadSession, renderList, renderSessions, selectInstance, tabLayout, carryNewDraft: (...args) => carryNewDraft(...args), clearChatWork: (...args) => clearChatWork(...args), resetContext: () => clearConversation({ reset: true }), isClearing: item => Boolean(item?.sessionId && isClearing(tabKey(item.id, item.sessionId))) });
const { clearConversation, isClearing } = createClearConversation({
  selected, conversationScope, resources, saveDraft: () => saveDraft(),
  stagedCount: key => stagedCount(key), waitForStaged: key => waitForStaged(key),
  applyCreatedSession: (...args) => applyCreatedSession(...args), focusPromptInput,
});
$('#clear-chat').onclick = () => clearConversation();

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
const { stagedCount, waitForStaged, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued, renderQueue, ensureSession, acceptQueueSnapshot, reportQueueAttention, drainQueue } = createPrompting({
  clearConversation, isClearing, annotations, state, selected, activityFor, resources, composerDefaults, acceptInit, acceptSession, cancelReply, changeModel, openModels, refreshCredits, replaceHistory, currentHistoryVersion, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, focusPromptInput, applyCreatedSession: (...args) => applyCreatedSession(...args), renderSessions, conversationScope, sessionTools,
});
const applyCreatedSession = createSessionResultHandler({
  $, state, resources, tabLayout, renderSessions,
  conversationScope, migrateNewDraft, sessionTools, persistChatWork, rememberActiveTab,
  acceptSession, renderMessages, loadSession, invalidateSession, forgetTabReply, clearChatWork, releaseActivity,
});
function bindProfileExtensions(item, onEvent) {
  components.bindConversationEvents?.(item, onEvent);
  bindAccountEvents?.(item, onEvent);
}
const { connectEvents } = createSessionEvents({ bindProfileExtensions, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession, composerDefaults, conversationScope, focused, handleUpdate, hasSessionLoad, loginInfo, openModels, queueKey, rebuildCommands, refreshProfileModels, reportQueueAttention, renderCancelReply, renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions, replaceHistory, resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl, showLogin, showPermission, dismissPermission, state });
bindSessionCreation({ selected, conversationScope, sessionDialogScope, disconnectProfile, composerDefaults, ensureConnected, applyCreatedSession, focusPromptInput, sessionTools });
components.initialize({ $, toast });
bindAccountDialog({ focused, focusAccount, openCreate, closeCreate });
bindProfileActions({ state, focused, selected, connectSelected, ensureConnected, disconnectProfile, renderAccountStatus, renderList, accountScope, conversationScope, copyCliCommand });
initSessionRename({ state, renderSessions, conversationScope });
({ archiveSessionTab } = createHistoryController({ tabLayout, openSessionTab: (...args) => openSessionTab(...args), state, conversationScope, historyScope, resources, saveDraft, persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession, setConfigOptions, setContextUsage, rememberActiveTab, focusPromptInput, activityFor, releaseActivity, clearChatWork }));

bindDirectoryDrop('#import-path-label', '#field-import', '#modal-error');
bindDirectoryDrop('#session-path-label', '#session-cwd', '#session-error');

bindNavigationOrder({ state, refresh, renderList });

// Initialize listeners before loading state; async rendering uses the same controllers.
const { refreshProxyExit, closeProxy } = initProxy({ selected: focused, render });
initSettings({ onProfilesImported: refresh });
initLayout();
refresh({ firstState, onHistoryReady: window.foxDesktopStartup?.workspaceReady }).catch(e => toast(e));
connectTabReplies(message => { state.conversationWriteError = message; renderSaveStatus(); });

window.addEventListener('pagehide', () => { state.source?.close(); state.source = null; });
window.addEventListener('pageshow', event => { if (event.persisted) { void refresh().catch(e => toast(e)); } });

initSelects();

const slashSearch = initSlashSearch({ input: $('#prompt-input'), commands: availableCommands, providerName: () => providerFor(selected()).name });
initPromptFiles({ selected, ensureSession, insertAttachment, replaceAttachment });
