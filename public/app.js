import { createSessionCapabilities } from './features/session/capabilities.js';
import { createSessionView } from './features/session/view.js';
import { createWorkStatus } from './features/composer/work-status.js';
import { providerFor } from '../shared/policies/providers.js';
import { api } from './core/api.js';
import { connectionStatus, clearConnection } from './core/connection-state.js';
import { syncNotificationScope } from './core/notifications.js';
import { createSessionActivity } from './core/session-activity.js';
import { createViewScope } from './core/view-scope.js';
import { bindDirectoryDrop } from './ui/directory-drop.js';
import { $, esc, toast, observeNotificationScope } from './ui/dom.js';
import { initTooltips } from './ui/hover-cards.js';
import { initGlassOverlays } from './ui/glass.js';
import { aiMarker } from './ui/indicators.js';
import { calibrateFontMetrics } from './ui/metrics.js';
import { initSelects } from './ui/select.js';
import { createAnnotationDrafts } from './features/composer/annotation-drafts.js';
import { initAttachmentLibrary } from './features/composer/attachment-library.js';
import { createCompressionSettings } from './features/composer/compression-settings.js';
import { bindDefaultsReset, createComposerDefaults } from './features/composer/defaults.js';
import { createComposerFocus } from './features/composer/focus.js';
import { bindTranscriptCopy } from './features/conversation/transcript-copy.js';
import { initPromptEditor } from './features/composer/prompt-editor.js';
import { initPromptFiles } from './features/composer/prompt-files.js';
import { createPrompting, insertBackgroundTask } from './features/composer/prompting.js';
import { createSessionTools } from './features/composer/session-tools.js';
import { initSlashSearch } from './features/composer/slash-commands.js';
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
import { createExpertPanels } from './features/session/experts.js';
import { createSessionTabs } from './features/navigation/tabs.js';
import { createAccountPanel } from './features/profiles/account-panel.js';
import { bindAccountDialog, createAccountStatus } from './features/profiles/account-status.js';
import { bindProfileActions, createCliCommandCopy } from './features/profiles/actions.js';
import { createProfilesController } from './features/profiles/controller.js';
import { createProfileFocus } from './features/profiles/focus-events.js';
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
initGlassOverlays();
// Load optional modules from the same availability snapshot as the workspace.
// Apply profile state only after controllers and event listeners are initialized.
const firstState = api('/api/state').then(data => ({ data }), error => ({ error }));
const components = await loadComponents((await firstState).data?.components);
$('#session-switches').innerHTML = settingSwitches({}, {level:'session', ids:{trustAllTools:'session-trust-tools',autoCompact:'session-auto'}});
initPromptEditor();
const state = {
  instances: [], selected: null, source: null, messages: [], commands: [], initialized: null,
  configOptions: [], advertisedCommands: [], modes: [], contextUsage: null, contextDetails: null,
};
observeNotificationScope(() => [state.selected, selected()?.sessionId]);

const workKey = () => queueKey() || `${state.selected}:@new`;
const { entries: sessionActivity, activityFor, release: releaseActivity } = createSessionActivity(state, workKey);
const accountScope = createViewScope(() => focused()?.id);
const conversationScope = createViewScope(() => `${state.selected}:${selected()?.sessionId}`);
const sessionDialogScope = createViewScope(() => state.selected);
// Context counters are cached per session/model so tab switches need no CLI request.
const { currentModel, setContextUsage, restoreContextUsage, setConfigOptions } = createContextState({ state, selected });
const { resources, renderSaveStatus, reportConversationError } = createWorkStatus({
  state, activityFor, workKey, syncWork: () => { syncDraft(); renderQueue(); },
});
const annotations = createAnnotationDrafts(resources);
const { tabLayout, restoreActiveTab, saveActiveTab } = createTabPreferences(state);
function rememberActiveTab() {
  syncNotificationScope();
  saveActiveTab(state.selected, selected()?.sessionId || null);
}
const { focus: focusPromptInput } = createComposerFocus({
  input: $('#prompt-input'),
  root: $('.composer'),
  surfaces: ['#model-menu', '#effort-menu', '#speed-menu', '#target-menu', '#compact-threshold'].map(selector => $(selector)),
});

function selected() { return state.instances.find(x => x.id === state.selected); }
const { focused, focusAccount, syncFocusEvents, loginInfo, restoreLogin, resetLogin, showLogin } = createProfileFocus({
  state, selected, accountScope, closeProxy: () => closeProxy(),
  renderAccountStatus: () => renderAccountStatus(), renderList: () => renderList(), renderAccount: () => renderAccount(),
});
bindLocalPaths({ selected, api, toast });
initAttachmentLibrary({ sessionId: () => selected()?.sessionId, legacyFiles: sid => state.instances.flatMap(item => item.conversations || []).find(entry => entry.sessionId === sid)?.files });
const { render, renderSessions, renderUsage } = createSessionView({
  selected, activityFor, syncSelectedUsage: () => syncSelectedUsage?.(), renderModelUsage: () => modelUsage.render(),
  renderList: () => renderList(), renderAccount: () => renderAccount(), renderMessages: () => renderMessages(),
  renderCancelReply: () => renderCancelReply(), renderSessionTabs: () => renderSessionTabs(),
  syncDraft: () => syncDraft(), syncTools: () => sessionTools.syncSession(),
  syncCompressionSettings: () => syncCompressionSettings(), renderAccountDirectory: () => renderAccountDirectory(),
  updateConnectionGate: () => updateConnectionGate(),
});
const { supports, availableCommands, rebuildCommands, acceptInit, acceptSession } = createSessionCapabilities({
  state, selected, setContextUsage, setConfigOptions, restoreContextUsage,
  refreshCommands: () => slashSearch.refresh(), refreshCredits: () => refreshCredits(),
  renderUsage, hideModelSurfaces: () => hideModelSurfaces(),
});
const { disconnectProfile, renderCancelReply, cancelReply, stopGenerations, stoppingProfiles } = createTaskControls({
  state, selected, focused, sessionActivity, activityFor, queueKey: () => queueKey(),
  connectionStatus, clearConnection, render, renderMessages: (...args) => renderMessages(...args),
  renderAccountStatus: () => renderAccountStatus(), renderList: () => renderList(), conversationScope,
});
const { renderAccountStatus } = createAccountStatus({ focused, stoppingProfiles });
const { updateConnectionGate, setStatus } = createSessionStatus({ selected, renderAccountStatus });
const { modelChoices, refreshProfileModels } = createProfileModelCatalog({
  state, conversationScope, setConfigOptions, rebuildCommands, openModels: () => openModels(),
});
const { ensureConnected } = createConnectionController({
  state, focused, stopGenerations, conversationScope, accountScope, render, renderAccount: () => renderAccount(),
  refreshCredits: (...args) => refreshCredits(...args), acceptInit, acceptSession,
  hasSessionLoad: id => hasSessionLoad(id), refreshProfileModels,
});
const { renderList, renderAccount, renderAccountDirectory, renderAccountStats } = createAccountPanel({
  accountUsage: components.accountUsage, state, focused, focusAccount, accountScope,
  refreshProxyExit: item => refreshProxyExit(item), renderAccountStatus,
  refreshCredits: (...args) => refreshCredits(...args), render,
});
let archiveSessionTab = () => {};
const { renderSessionTabs, openSessionTab, connectTabReplies, forgetTabReply } = createSessionTabs({
  handleExpertAction: createExpertPanels({ conversationScope, openSession: (...args) => openSessionTab(...args) }),
  state, tabLayout, selectInstance: (...args) => selectInstance(...args),
  loadSession: (...args) => loadSession(...args), archiveSessionTab: (...args) => archiveSessionTab(...args),
  clearSession: (...args) => clearConversation(...args),
  switchLinkedTab: (...args) => switchLinkedTab(...args),
});
const {
  history: transcriptHistory, recoverTranscript, connectSelected, hasEarlierHistory, loadEarlierHistory, replaceHistory, currentHistoryVersion,
  sessionLoads, hasSessionLoad, loadSession, selectInstance, invalidateSession,
} = createSessionLoading({
  acceptInit, acceptSession, applyPendingModelOptions: (...args) => applyPendingModelOptions(...args),
  connectEvents: (...args) => connectEvents(...args), conversationScope,
  drainQueue: (...args) => drainQueue(...args), ensureConnected,
  persistChatWork: (...args) => persistChatWork(...args),
  refreshCredits: (...args) => refreshCredits(...args),
  refreshProfileModels, rememberActiveTab, render,
  renderCreditPlaceholder: (...args) => renderCreditPlaceholder(...args),
  renderMessages: (...args) => renderMessages(...args), renderSessions, renderUsage, replayHistory,
  resetLogin, resources, restoreLogin, selected, setConfigOptions, setContextUsage, setStatus,
  showHistoryLoading: () => conversationView.showHistoryLoading(),
  historyView: () => conversationView.historyView(),
  closeSlashSearch: () => slashSearch.close(), state, syncFocusEvents,
});
const {
  syncSelectedUsage, renderSessionUsage, renderCreditPlaceholder = () => {}, refreshCredits = async () => {},
  bindEvents: bindAccountEvents,
} = components.mountUsage({
  state, selected, currentModel: () => modelUsage.composerModel(), activityFor, focused, renderList,
  renderAccountStats, maybeAutoSwitch: item => maybeAutoSwitch(item),
}) ?? {};
const composerDefaults = createComposerDefaults({ state, selected, resources, render: () => { syncCompressionSettings(); renderUsage(); } });
const compression = createCompressionSettings({ state, selected, resources, composerDefaults });
const { compactElapsed, syncCompressionSettings } = compression;
const {
  hideModelSurfaces, onModelLock, modelRate, blocked: modelBlocked, pendingModelOptions,
  applyPendingModelOptions, openModels, changeModel,
} = createModelsController({
  state, selected, conversationScope, resources, queueKey: () => queueKey(), activityFor, renderUsage,
  setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits,
  pricing: components.pricing, ensureSession: (...args) => ensureSession(...args),
  rememberDefaults: composerDefaults.remember,
});
const modelUsage = createModelUsage({
  $, state, selected, modelChoices, supports, modelBlocked, pendingModelOptions,
  modelRate, renderChatTarget: () => renderChatTarget(),
  renderCreditPlaceholder,
});
const quietMode = createQuietMode({ onChange: () => conversationView.changeQuietMode() });
bindTranscriptCopy({ quietMode: quietMode.mode });
const conversationView = createConversationView({
  switchDirection: tabLayout.direction,
  insertBackgroundTask,
  onModelLock,
  syncConversationExtensions: components.mountConversation({ selected, annotations }),
  renderSessionUsage,
  hasEarlierHistory,
  loadEarlierHistory,
  quiet: quietMode.mode,
  state,
  selected,
  renderQueue: () => renderQueue(),
  isCompacting: () => state.compacting,
  compactElapsed,
  aiMarker,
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
const { refresh } = createStartup({
  tabLayout, readAccountUsage: components.accountUsage?.read, acceptInit, activityFor, conversationScope,
  loadSession, rememberActiveTab, render, renderAccount, renderList, resources, restoreActiveTab, selected,
  state, syncFocusEvents,
});
const copyCliCommand = createCliCommandCopy({ focused, accountScope });
const { openCreate, closeCreate } = createProfilesController({ state, selected: focused, focusAccount, resources, selectInstance, render, clearChatWork: (...args) => clearChatWork(...args), refresh, copyCliCommand });
const { renderChatTarget, maybeAutoSwitch, switchLinkedTab, keepPendingForCreated } = createAccountSwitching({
  readAccountUsage: components.accountUsage?.read, state,
  selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, renderList,
  renderSessions, selectInstance, tabLayout, carryNewDraft: (...args) => carryNewDraft(...args),
  resetContext: () => clearConversation({ reset: true }),
  isSubmitting: item => isSubmitting(item),
  isClearing: item => Boolean(item?.sessionId && isClearing(tabKey(item.id, item.sessionId))),
});
const { clearConversation, isClearing } = createClearConversation({
  selected, conversationScope, resources, saveDraft: () => saveDraft(),
  stagedCount: key => stagedCount(key), waitForStaged: key => waitForStaged(key),
  applyCreatedSession: (...args) => applyCreatedSession(...args), focusPromptInput,
});

bindDefaultsReset($('#composer-defaults'), composerDefaults, renderUsage);

const sessionTools = createSessionTools({
  $, toast, selected,
  bindMountContext: components.bindMountContext && (options => components.bindMountContext({
    $, toast, ...options, captureView: () => conversationScope.capture(),
    isBusy: () => state.replyPending || state.busy || state.compacting || hasQueued(),
  })),
});
const {
  isSubmitting, stagedCount, waitForStaged, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft,
  carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued, renderQueue, ensureSession,
  acceptQueueSnapshot, reportQueueAttention, drainQueue,
} = createPrompting({
  transcript: conversationView.queueTranscript,
  clearConversation, isClearing, annotations, state, selected, activityFor, resources, composerDefaults,
  acceptInit, acceptSession, cancelReply, changeModel, openModels, refreshCredits, history: transcriptHistory, replaceHistory,
  currentHistoryVersion, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply,
  applyPendingModelOptions, ensureConnected, focusPromptInput,
  applyCreatedSession: (...args) => applyCreatedSession(...args), renderSessions, conversationScope,
  sessionTools,
});
const applyCreatedSession = createSessionResultHandler({
  $, state, resources, tabLayout, renderSessions,
  conversationScope, migrateNewDraft, sessionTools, persistChatWork, rememberActiveTab,
  acceptSession, renderMessages, loadSession, invalidateSession, forgetTabReply, clearChatWork, releaseActivity,
  keepPendingForCreated,
});
function bindProfileExtensions(item, onEvent) {
  components.bindConversationEvents?.(item, onEvent);
  bindAccountEvents?.(item, onEvent);
}
const { connectEvents } = createSessionEvents({
  bindProfileExtensions, sessionTools, acceptInit, acceptQueueSnapshot, acceptSession, activityFor, applyCreatedSession,
  composerDefaults, history: transcriptHistory, recoverTranscript, focused, handleUpdate, hasSessionLoad, loginInfo, openModels,
  queueKey, rebuildCommands, refreshProfileModels, reportQueueAttention, renderCancelReply,
  renderCreditPlaceholder, renderList, renderMessages, renderQueue, renderSessions,
  resetLogin, resources, sessionActivity, setConfigOptions, setContextUsage, setStatus, showExternalUrl,
  showLogin, showPermission, dismissPermission, state,
});
bindSessionCreation({ selected, conversationScope, sessionDialogScope, disconnectProfile, composerDefaults, applyCreatedSession, focusPromptInput, sessionTools });
components.initialize({ $, toast });
bindAccountDialog({ focused, focusAccount, openCreate, closeCreate });
bindProfileActions({ state, focused, connectSelected, ensureConnected, disconnectProfile, renderAccountStatus, renderList, accountScope, copyCliCommand });
initSessionRename({ state, renderSessions, conversationScope });
({ archiveSessionTab } = createHistoryController({
  tabLayout, openSessionTab, state, conversationScope, resources, saveDraft,
  persistChatWork, renderSessions, renderMessages, loadSession, invalidateSession, setConfigOptions,
  setContextUsage, rememberActiveTab, focusPromptInput, activityFor, releaseActivity, clearChatWork,
}));

bindDirectoryDrop('#import-path-label', '#field-import', '#modal-error');
bindDirectoryDrop('#session-path-label', '#session-cwd', '#session-error');

bindNavigationOrder({ state, refresh, renderList });

// Initialize listeners before loading state; async rendering uses the same controllers.
const { refreshProxyExit, closeProxy } = initProxy({ selected: focused, render });
initSettings({ onProfilesImported: refresh });
initLayout();
connectTabReplies(reportConversationError);

window.addEventListener('pagehide', () => {
  state.source?.close();
  state.focusSource?.close();
  state.source = state.focusSource = null;
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  syncFocusEvents();
  void refresh().catch(error => toast(error));
});

initSelects();

const slashSearch = initSlashSearch({ input: $('#prompt-input'), commands: availableCommands, providerName: () => providerFor(selected()).name });
initPromptFiles({ selected, ensureSession, insertAttachment, replaceAttachment });

refresh({ firstState, onHistoryReady: window.foxDesktopStartup?.workspaceReady }).catch(error => toast(error));
