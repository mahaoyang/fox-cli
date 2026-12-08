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
import { ccrOrigin, saveDeepseekCredentials } from '../infrastructure/providers/deepseek-credentials.mjs';
import { listAttachments, deleteAttachments } from '../infrastructure/files/attachment-library.mjs';
import { previewFile } from '../infrastructure/files/attachments.mjs';
import { openInFileManager } from '../infrastructure/files/file-manager.mjs';
import appUpdate from '../infrastructure/system/app-update.cjs';
import { ApplicationError } from '../../shared/contracts/errors.js';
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
    listAttachments, deleteAttachments, previewFile, openInFileManager,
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
  const profiles = [createSessionActions({
    mountContexts: deps.mountContexts,
    transferReferences: deps.transferReferences,
    transferContextPlan: deps.transferContextPlan,
    openInFileManager, addFile, searchFiles, previewFile,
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
  }), createTaskActions({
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
  }), createProfileActions({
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
  })];
  function guarded(execute, group) {
    const readOnly = new Set(['get-task', 'model-options', 'get-defaults', 'proxy-diagnostics', 'proxy-exit', 'search-files', 'preview-file', 'session-preview', 'session-transcript', 'export-sessions', 'history-search', 'history']);
    return async request => {
      const { id, operation, input } = request, item = deps.instances.get(id);
      if (!item) throw new ApplicationError('实例不存在', { status: 404 });
      const proxyOnlyUpdate = operation === 'update' && input && !input.importPath && !input.apiKey && (input.proxyUri !== undefined || input.proxyEnabled !== undefined);
      if (group === 'profiles' && ['delete', 'login', 'update'].includes(operation) && !proxyOnlyUpdate && deps.lifecycle.isLocked(id)) throw new ApplicationError('会话正在处理，请稍后重试');
      if (!readOnly.has(operation)) {
        if (deps.lifecycle.isProfileLocked(id) && !['cancel', 'permission', 'stop'].includes(operation)) throw new ApplicationError('配置正在处理，请稍后重试');
        if (deps.importingProfiles.has(id) && operation !== 'stop') throw new ApplicationError('配置正在导入，请稍后重试');
      }
      const resolvedRequest = { ...request, item };
      const replacesCredentials = input?.importPath || input?.apiKey;
      const updatesProxy = input?.proxyUri !== undefined || input?.proxyEnabled !== undefined;
      if (group === 'profiles' && operation === 'update' && (replacesCredentials || updatesProxy)) {
        const interruptConnection = proxyOnlyUpdate && input.proxyEnabled === false
          && item.proxyEnabled !== false && deps.lifecycle.isLocked(id);
        const update = deps.lifecycle.exclusive(id, () => execute(resolvedRequest), { allowBusy: Boolean(proxyOnlyUpdate) });
        if (interruptConnection) {
          // Release a stalled connection operation after fencing new work.
          const error = new Error('代理配置已更新，已断开连接');
          deps.abortStart?.(id, error.message);
          deps.rejectPending?.(id, error);
          deps.stopChild?.(deps.acpProcesses, id);
        }
        return update;
      }
      return execute(resolvedRequest);
    };
  }
  return { application, sessions: guarded(profiles[0], 'sessions'), tasks: guarded(profiles[1], 'tasks'), profiles: guarded(profiles[2], 'profiles') };
}
