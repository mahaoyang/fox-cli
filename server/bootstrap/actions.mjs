import { createProviderTaskProtocol } from '../infrastructure/providers/task-protocol.mjs';
import { ensureWorkspace } from '../infrastructure/files/paths.mjs';
import { proxyNodes, exitInfo } from '../infrastructure/network/proxy-tools.mjs';
import { waitForPort } from '../infrastructure/network/proxy.mjs';
import { agentEnv as defaultAgentEnv } from '../infrastructure/processes/agent-env.mjs';
import { resolveSystemBinary } from '../infrastructure/processes/installed-binary.mjs';
import { claudeEnv, claudeTerminalUnset, resolveClaude } from '../infrastructure/providers/claude-runtime.mjs';
import { antigravityEnv, resolveAntigravity } from '../infrastructure/providers/antigravity.mjs';
import { writeJson } from '../infrastructure/persistence/json.mjs';
import { addFile, searchFiles } from '../infrastructure/files/attachments.mjs';
import { parseProxy } from '../infrastructure/network/proxy.mjs';
import { exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile } from '../infrastructure/files/profile-transfer.mjs';
import { createZip, readZip } from '../infrastructure/files/zip.mjs';
import { ccrOrigin, saveDeepseekCredentials } from '../infrastructure/providers/deepseek-credentials.mjs';
import { appendReferences, listAttachments, deleteAttachments } from '../infrastructure/files/attachment-library.mjs';
import { previewFile } from '../infrastructure/files/attachments.mjs';
import { openInFileManager } from '../infrastructure/files/file-manager.mjs';
import appUpdate from '../infrastructure/system/app-update.cjs';
import { guardProfileActions } from '../application/management/profile-action-guard.mjs';
import { createApplicationActions } from '../application/management/actions.mjs';
import { createSessionActions } from '../application/sessions/actions.mjs';
import { createTaskActions } from '../application/tasks/actions.mjs';
import { createProfileActions } from '../application/profiles/actions.mjs';

export function createBackendActions(deps) {
  const application = createApplicationActions({
    durableTasks: deps.durableTasks, durableLaunch: deps.durableLaunch,
    ensureWorkspace, profileFiles: deps.profileFiles,
    antigravityEnv, resolveAntigravity, claudeEnv, claudeTerminalUnset, resolveClaude, agentEnv: deps.agentEnv ?? defaultAgentEnv, resolveSystemBinary,
    writeJson,
    ccrOrigin, saveDeepseekCredentials, exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile, parseProxy,
    createZip, readZip, toolSettings: deps.toolSettings,
    appendReferences, readAttachmentReferences: deps.readAttachmentReferences, listAttachments, deleteAttachments, previewFile, openInFileManager,
    checkUpdate: appUpdate.checkUpdate,
    profileState: deps.profileState,
    conversationState: deps.conversationState,
    DATA: deps.DATA,
    sharedWorkspace: deps.sharedWorkspace,
    instances: deps.instances,
    loginProcesses: deps.loginProcesses,
    proxyProcesses: deps.proxyProcesses,
    acpProcesses: deps.acpProcesses,
    formDefaults: deps.formDefaults,
    importingProfiles: deps.importingProfiles,
    instanceHome: deps.instanceHome,
    ensureProfile: deps.ensureProfile,
    initializeKiroCredentials: deps.initializeKiroCredentials,
    save: deps.save,
    appSettings: deps.appSettings,
    SETTINGS_STORE: deps.SETTINGS_STORE,
    lifecycle: deps.lifecycle,
    runtimeResources: deps.runtimeResources,
    runtimes: deps.runtimes,
    prepareKiro: deps.prepareKiro,
    applyProxy: deps.applyProxy,
    cleanupAttachments: deps.cleanupAttachments,
    conversations: deps.conversations,
    importProfile: deps.importProfile,
    sanitize: deps.sanitize,
    publish: deps.publish,
  });
  const sessions = createSessionActions({
    mountContexts: deps.mountContexts,
    transferReferences: deps.transferReferences,
    transferContextPlan: deps.transferContextPlan,
    listTools: deps.listTools, openInFileManager, addFile, searchFiles, previewFile,
    queueService: deps.queueService,
    profileState: deps.profileState,
    conversationState: deps.conversationState,
    DATA: deps.DATA,
    sessionService: deps.sessionService,
    readTranscriptPage: deps.readTranscriptPage,
    instances: deps.instances,
    instanceHome: deps.instanceHome,
    save: deps.save,
    lifecycle: deps.lifecycle,
    conversations: deps.conversations,
    sessions: deps.sessions,
    saveConversations: deps.saveConversations,
    sanitize: deps.sanitize,
    startAcp: deps.startAcp,
    providerSessions: deps.providerSessions,
    hasActivePrompt: deps.hasActivePrompt,
    publish: deps.publish,
    rememberSession: deps.rememberSession,
    sessionRegistry: deps.sessionRegistry,
    saveSessionRegistry: deps.saveSessionRegistry,
    initializations: deps.initializations,
  });
  const tasks = createTaskActions({
    durableTasks: deps.durableTasks,
    profileState: deps.profileState,
    conversationState: deps.conversationState,
    runner: deps.runner,
    compaction: deps.compaction,
    queueService: deps.queueService,
    promptService: deps.promptService,
    promptBlocks: deps.promptBlocks,
    modelService: deps.modelService,
    compactService: deps.compactService,
    acpProcesses: deps.acpProcesses,
    conversations: deps.conversations,
    sessions: deps.sessions,
    providerSessions: deps.providerSessions,
    rpc: deps.rpc,
    initializations: deps.initializations,
    reconnectSession: deps.reconnectSession,
    operation: deps.operation,
    hasActivePrompt: deps.hasActivePrompt,
    promptKey: deps.promptKey,
    cancellingPrompts: deps.cancellingPrompts,
    providerTasks: createProviderTaskProtocol(deps),
    settleCancelledPrompt: deps.settleCancelledPrompt,
    modeService: deps.modeService,
    permissionRequests: deps.permissionRequests,
    answerPermission: deps.answerPermission,
  });
  const profiles = createProfileActions({
    durableTasks: deps.durableTasks,
    waitForPort, proxyNodes, exitInfo, profileFiles: deps.profileFiles,
    listAttachments, ccrOrigin, saveDeepseekCredentials, parseProxy,
    profileState: deps.profileState,
    conversationState: deps.conversationState,
    DATA: deps.DATA,
    managedWorkspace: deps.managedWorkspace,
    proxyDiagnostics: deps.proxyDiagnostics,
    forgetProxyDiagnostics: deps.forgetProxyDiagnostics,
    runner: deps.runner,
    queueService: deps.queueService,
    instances: deps.instances,
    closeStreams: deps.closeStreams,
    loginProcesses: deps.loginProcesses,
    proxyProcesses: deps.proxyProcesses,
    acpProcesses: deps.acpProcesses,
    importingProfiles: deps.importingProfiles,
    instanceHome: deps.instanceHome,
    save: deps.save,
    lifecycle: deps.lifecycle,
    runtimeResources: deps.runtimeResources,
    importProfile: deps.importProfile,
    conversations: deps.conversations,
    sessions: deps.sessions,
    saveConversations: deps.saveConversations,
    sanitize: deps.sanitize,
    startAcp: deps.startAcp,
    abortStart: deps.abortStart,
    kiroModelRefreshes: deps.kiroModelRefreshes,
    kiroModels: deps.kiroModels,
    hasActivePrompt: deps.hasActivePrompt,
    markDisconnected: deps.markDisconnected,
    publish: deps.publish,
    stopAcpAndWait: deps.stopAcpAndWait,
    rejectPending: deps.rejectPending,
    compactWaiters: deps.compactWaiters,
    starts: deps.starts,
    codexLogin: deps.codexLogin,
    checkProxyConfig: deps.checkProxyConfig,
    startLogin: deps.startLogin,
    stopChild: deps.stopChild,
    initializations: deps.initializations,
    diagnostics: deps.diagnostics,
    proxyDefaults: deps.proxyDefaults,
    startProxy: deps.startProxy,
    appSettings: deps.appSettings,
  });
  const admission = {
    instances: deps.instances,
    lifecycle: deps.lifecycle,
    importingProfiles: deps.importingProfiles,
    interruptConnection(id, error) {
      deps.abortStart?.(id, error.message);
      deps.rejectPending?.(id, error);
      deps.stopChild?.(deps.acpProcesses, id);
    },
  };
  return {
    application,
    sessions: guardProfileActions(admission, sessions, 'sessions'),
    tasks: guardProfileActions(admission, tasks, 'tasks'),
    profiles: guardProfileActions(admission, profiles, 'profiles'),
  };
}
