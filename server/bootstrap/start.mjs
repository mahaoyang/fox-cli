import { createTurnTiming } from '../application/tasks/turn-timing.mjs';
import { createExpertBridge } from '../application/tasks/expert-bridge.mjs';
import { createSessionTags } from '../application/sessions/session-tags.mjs';
import { createExpertSessions } from '../application/sessions/expert-sessions.mjs';
import { createExpertSettings } from '../application/sessions/expert-settings.mjs';
import { createExpertJobs } from '../application/tasks/expert-jobs.mjs';
import { createTaskMcpEndpoint } from '../infrastructure/durable-tasks/mcp.mjs';
import { createKiroUpdateNormalizer } from '../infrastructure/providers/kiro-update.mjs';
import { createSessionExecution } from '../application/tasks/session-execution.mjs';
import { createTransferReferenceResolver } from '../application/sessions/transfer-references.mjs';
import { createTransferContextPlanner } from '../application/sessions/transfer-files.mjs';
import { readCompactedRollout } from '../infrastructure/providers/codex-rollout-transfer.mjs';
import { createProjectStorage } from '../infrastructure/files/projects.mjs';
import { createProxyConfigStorage, findLoopbackPort } from '../infrastructure/network/proxy-config-storage.mjs';
import { createCodexLoginStorage } from '../infrastructure/providers/codex-login-storage.mjs';
import { createKiroLoginStorage } from '../infrastructure/providers/kiro-login-storage.mjs';
import { parseProxy, waitForPort } from '../infrastructure/network/proxy.mjs';
import { createProxyDiagnostics } from '../infrastructure/network/proxy-diagnostics.mjs';
import { antigravityAcpArgs, antigravityEnv, configureAntigravitySessions, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity } from '../infrastructure/providers/antigravity.mjs';
import { backgroundGuidance } from '../infrastructure/providers/background-guidance.mjs';
import { resolveSystemBinary } from '../infrastructure/processes/installed-binary.mjs';
import { restorePendingKiroCredentials } from '../infrastructure/providers/kiro-credentials.mjs';
import { createSimulation } from '../infrastructure/providers/simulation.mjs';
import { createCcrModelDiscovery } from '../infrastructure/providers/codex-ccr-models.mjs';
import { readCliLogs } from '../infrastructure/logging/cli.mjs';
import { createSessionProcesses } from '../infrastructure/processes/sessions.mjs';
import { discoverKiroModelTemplate } from '../infrastructure/providers/kiro-model-template.mjs';
import { ccrOrigin, deepseekCredentials } from '../infrastructure/providers/deepseek-credentials.mjs';
import { createDeepseekAdapter } from '../infrastructure/providers/deepseek.mjs';
import { createClaudeAdapter } from '../infrastructure/providers/claude.mjs';
import { claudeEnv, claudeSystemEnv, resolveClaude } from '../infrastructure/providers/claude-runtime.mjs';
import { cachedCcrModels } from '../infrastructure/providers/ccr-model-cache.mjs';
import { createCcrClientAdapter, createCcrLaunchConfig, getCcrUsage } from '../infrastructure/providers/ccr.mjs';
import { createCodexAdapter } from '../infrastructure/providers/codex.mjs';
import { realUserHome, agentDirectories, executableSearchPath } from '../infrastructure/processes/agent-env.mjs';
import { adoptAttachmentAliases, listAttachments } from '../infrastructure/files/attachment-library.mjs';
import { collectAttachments, promptBlocks } from '../infrastructure/files/attachments.mjs';
import { createProviderSessionProtocol } from '../infrastructure/providers/session-protocol.mjs';
import { normalizeDirectory, ensureWorkspace, discardEmptyWorkspace, referencePathExists } from '../infrastructure/files/paths.mjs';
import { createHttpDrain } from '../transport/http-drain.mjs';
import { createEventPackets } from '../transport/event-packet.mjs';
import { createPromptHistoryStore } from '../infrastructure/persistence/prompt-history.mjs';
import { createPromptHistoryActions } from '../application/sessions/prompt-history.mjs';
import { createProcessControl } from '../infrastructure/processes/control.mjs';
import { createModelCatalog } from '../application/system/model-catalog.mjs';
import { createSessionDiscovery } from '../application/connections/discovery.mjs';
import { createBackendQueries } from '../application/state/queries.mjs';
import { createEventStreams, SESSION_REPLY_STREAM } from '../transport/events.mjs';
import { machineSeed } from '../infrastructure/system/identity.mjs';
import { createMaintenance } from '../application/system/maintenance.mjs';
import { createShutdown } from '../application/system/shutdown.mjs';
import { createConversationState, createProfileState } from '../application/state/catalog.mjs';
import { createBackendActions } from './actions.mjs';
import { createProfileQueries } from '../application/profiles/queries.mjs';
import { createConversationCatalog } from '../application/state/conversations.mjs';
import { createConversationPersistence } from '../infrastructure/persistence/conversations.mjs';
import { createEventPublisher } from '../infrastructure/events/hub.mjs';
import { createProviderRuntime } from '../application/connections/runtime.mjs';
import { createRuntimeResources } from '../infrastructure/processes/resources.mjs';
import { createSteerAction } from '../application/tasks/control-actions.mjs';
import { createProviderTaskProtocol } from '../infrastructure/providers/task-protocol.mjs';
import { createQueueService } from '../application/queues/controller.mjs';
import { createSessionService } from '../application/sessions/create.mjs';
import { createModeService } from '../application/tasks/mode.mjs';
import { createModelService } from '../application/tasks/model.mjs';
import { createCompactService } from '../application/tasks/compact.mjs';
import { createPromptService } from '../application/tasks/prompt.mjs';
import { createHttpHandler } from '../transport/index.mjs';
import { registerComponents } from './components.mjs';
import { registerSessionComponents } from './session-components.mjs';
import { createCompactionManager } from '../application/tasks/compaction-jobs.mjs';
import { createCodexLogin } from '../application/profiles/codex-login.mjs';
import { lockStore } from '../infrastructure/persistence/lock.mjs';
import { readJson, writeJson } from '../infrastructure/persistence/json.mjs';
import { createLoginManager } from '../application/profiles/kiro-login.mjs';
import { createSessionLifecycle } from '../application/sessions/lifecycle.mjs';
import { normalizeCreationSettings } from '../domain/creation-settings.mjs';
import { migrateLinkedSessions } from '../domain/conversation-draft.mjs';
import { createProfileStore } from '../infrastructure/files/profiles.mjs';
import { createProxyManager } from '../application/network/proxy-manager.mjs';
import { createAcpTransport } from './acp.mjs';
import { createRuntimeLog } from '../infrastructure/logging/runtime.mjs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { RuntimeManager } from '../infrastructure/providers/runtimes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProcessManager } from '../infrastructure/processes/manager.mjs';
import { createDurableTaskStore } from '../infrastructure/durable-tasks/store.mjs';
import { createTaskLaunchEndpoint } from '../infrastructure/durable-tasks/endpoint.mjs';
import { createDurableTaskLaunch } from '../application/tasks/durable-launch.mjs';
import { createBackgroundActivity } from '../application/tasks/background-activity.mjs';

export async function startBackend({ ROOT, packedAssets }) {
// The desktop app keeps the established store path so upgrades retain user data.
// Running the backend directly (tests, tooling) requires an explicit data directory.
if (process.env.FOX_DESKTOP !== '1' && !process.env.FOX_DATA_DIR) { console.error('FOX_DATA_DIR is required outside the desktop app'); process.exit(1); }
const DATA = process.env.FOX_DATA_DIR || path.join(os.homedir(), '.fox-cli-manager');
lockStore(DATA);
const processes = createProcessManager(DATA);
const spawn = processes.spawn;
const logRuntime = createRuntimeLog(DATA);
logRuntime({ source: 'backend', event: 'started', pid: process.pid });
const runtimes = new RuntimeManager(DATA);
const {
  agentEnv, systemAgentEnv, initializeAgentDirectories,
  toolsService, mountedPathResolver, toolSettings, toolCatalogFields, mountContexts, componentRoutes, availability,
} = await registerComponents({ ROOT, DATA, runtimes });
const STORE = path.join(DATA, 'instances.json');
const PORT = Number(process.env.PORT ?? 4177);
const profileState = createProfileState(readJson(STORE, []));
const { instances } = profileState;
const streams = new Map();
const loginProcesses = new Map();
const proxyProcesses = new Map();
const acpProcesses = new Map();
runtimes.inUse = (name, systemBinary) => [acpProcesses, loginProcesses, proxyProcesses].some(group => [...group.values()].some(child => {
  const binaries = child.activeBinaries ? child.activeBinaries() : [child.spawnfile || child.spawnargs?.[0] || ''];
  const sys = systemBinary || ((name === 'agy' || name === 'claude') ? runtimes.detectSystem(name)?.binary : null);
  return binaries.some(binary =>
    binary.startsWith(path.join(runtimes.root, name) + path.sep) || (Boolean(sys) && binary === sys)
  );
}));
let queueService;
const {
  runner, promptKey, cancellingPrompts, activeSessionIds, hasActivePrompt, trackProviderTurn, stopReply, cancelTask,
} = createSessionExecution({
  acquire: id => runtimeResources.acquire(id),
  publish,
  publishReply: reply => publishEvent(SESSION_REPLY_STREAM, 'reply', reply),
  checkpoint: () => checkpointConversations(),
  taskChanged: task => queueService?.taskChanged(task),
  cancel: (id, sessionId, taskId) => actions.tasks({ operation: 'cancel', id, input: { sessionId, taskId } }),
});

const compactWaiters = new Map();
const permissionRequests = new Map();
const conversationState = createConversationState();
const { sessions, conversations } = conversationState; // Durable conversations; runtime connection and archive state are independent.
const diagnostics = new Map();
const initializations = new Map();
const proxyDefaults = new Map();
const kiroModels = new Map();
const kiroModelRefreshes = new Map();
const importingProfiles = new Set();
const durableTasks = createDurableTaskStore(DATA);
const { profileFiles, instanceHome, sharedWorkspace, restoreWorkspace, newWorkspace, ensureProfile, importProfile, sessionRegistry, saveSessionRegistry, managedWorkspace, cleanupWorkspace } = createProfileStore(DATA, importingProfiles, agentEnv);
const { rememberSession, markDisconnected } = createConversationCatalog({ conversationState, conversations, instances, changed: id => { checkpointConversations(); publish(id, 'conversations', sanitize(instances.get(id))); }, checkpoint: () => checkpointConversations() });
function checkWorkspace(cwd) {
  if (restoreWorkspace(cwd)) logRuntime({ source: 'workspace', event: 'recreated', cwd });
}
const turnTiming = createTurnTiming(logRuntime);
const { rpc, notify, answerPermission, handleAcpLine, rejectPending, settleCancelledPrompt } = createAcpTransport({ turnTiming, acpProcesses, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish, logRuntime, normalizeUpdate: createKiroUpdateNormalizer(conversations), contextChanged: (id, sid) => queueService?.contextChanged(id, sid) });
const { stopChild, stopAndWait: stopAcpAndWait } = createProcessControl({ defaultGroup: acpProcesses, onStop: (group, id) => { if (group === acpProcesses) rejectPending(id, new Error('Kiro ACP 已断开')); } });
const { operation, requireSessionCapability, listSavedSessions } = createSessionDiscovery({ instances, initializations, acpProcesses, conversations, rpc });
const providerSessions = createProviderSessionProtocol({ rpc, acpProcesses, kiroModels, kiroModelRefreshes, refreshKiroModels: (...args) => refreshKiroModels(...args) });
const compaction = createCompactionManager({
  waiters: compactWaiters, rpc, operation, notify, settleCancelledPrompt, logRuntime,
  activity: (id, sid) => acpProcesses.get(id)?.compactionActivity?.(sid),
});

const { validateProxyUpgrade, checkProxyConfig, startProxy, applyProxy, assertProxy, proxyDiagnostics, forgetProxyDiagnostics } = createProxyManager({ createProxyDiagnostics, parseProxy, waitForPort, findLoopbackPort, configStorage: createProxyConfigStorage(DATA), runtimes, spawn, ensureProfile, proxyProcesses, proxyDefaults, publish, logRuntime,
  onFailure: (id, error) => {
    stopChild(acpProcesses, id, 'SIGKILL'); stopChild(loginProcesses, id, 'SIGKILL');
    markDisconnected(id);
    publish(id, 'log', { text: error.message });
    publish(id, 'status', { status: 'stopped', loginPending: false, error: error.message });
  },
});
runtimes.beforeActivate = (name, binary, version) => {
  if (name === 'sing-box') return validateProxyUpgrade(instances.values(), binary, version);
};

const { prepareKiro, startAcp, abortStart, refreshKiroModels, queryAntigravityUsage, deleteAntigravitySession, reconnectSession, starts } = createProviderRuntime({ checkWorkspace, createCcrClientAdapter, createCcrLaunchConfig, getCcrUsage, cachedCcrModels, claudeEnv, claudeSystemEnv, resolveClaude, createClaudeAdapter, createDeepseekAdapter, ccrOrigin, deepseekCredentials, discoverKiroModelTemplate, createSessionProcesses, readCliLogs, createCcrModelDiscovery, createCodexAdapter, createSimulation, restorePendingKiroCredentials, initializeAgentDirectories, executableSearchPath, realUserHome, systemAgentEnv, resolveSystemBinary, antigravityAcpArgs, antigravityEnv, configureAntigravitySessions, backgroundGuidance, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity,  ensureProfile, runtimes, spawn, importingProfiles, acpProcesses, proxyProcesses, loginProcesses, sessions, conversations, initializations, diagnostics, kiroModels, kiroModelRefreshes, applyProxy, assertProxy, stopChild, markDisconnected, handleAcpLine, permissionRequests, compactWaiters, rpc, providerSessions, publish, rejectPending, rememberModelCatalog: (provider, data) => rememberModelCatalog(provider, data), requireSessionCapability,
  acquireProviderBackground: id => runtimeResources.acquire(id),
  checkpointProviderEvents: () => checkpointConversations(),
  openProviderMcp: durableTasks && ((id, sessionId) => durableLaunch.forMcp(id, sessionId)),
  callExpert: (id, sid, input, signal) => expertBridge.call(id, sid, input, signal),
  startProviderTask: durableTasks && ((id, sid, declaration, signal) => durableLaunch.startForProvider(id, sid, declaration, signal)),
  trackProviderTurn,
  logRuntime,
});

const { startLogin: startKiroLogin } = createLoginManager({ stageKiroLogin: createKiroLoginStorage({ instanceHome, agentEnv, agentDirectories }), loginProcesses, acpProcesses, sessions, prepareKiro, applyProxy, assertProxy, runtimes, publish, spawn });

const codexLogin = createCodexLogin({ createCodexAdapter,  spawn, runtimes, stageCodexLogin: createCodexLoginStorage({ ensureProfile, instanceHome }), applyProxy, assertProxy, loginProcesses, importingProfiles, publish, stopAcpAndWait, connected: id => acpProcesses.has(id) });
const startLogin = (item, options) => item.provider === 'codex' ? codexLogin.start(item) : startKiroLogin(item, options);

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const SETTINGS_STORE = path.join(DATA, 'settings.json');
const appSettings = readJson(SETTINGS_STORE, {});
const rememberModelCatalog = createModelCatalog({ appSettings, persist: value => writeJson(SETTINGS_STORE, value) });
const CHAT_STORE = path.join(DATA, 'sessions.json');
const eventPackets = createEventPackets();
const publishEvent = createEventPublisher({ streams, eventPackets });
const conversationPersistence = createConversationPersistence({ file: CHAT_STORE, conversationState, conversations, instances, sessions,
  onWriteStatus: message => publishEvent(SESSION_REPLY_STREAM, 'conversation-write-status', message),
  canEvict: (id, sid) => !runner.busy(id, sid) && !lifecycle.isLocked(id, sid),
});
const saveConversations = conversationPersistence.save;
const checkpointConversations = conversationPersistence.schedule;
if (migrateLinkedSessions(conversations)) await saveConversations();
normalizeCreationSettings(appSettings, instances);
const formDefaults = appSettings.creationDefaults;
writeJson(SETTINGS_STORE, appSettings); save();

function save() { writeJson(STORE, [...instances.values()]); }
function publish(id, event, data) {
  // Attach the durable transcript revision at the composition boundary so all
  // ACP update producers participate in client cache validation consistently.
  if (event === 'acp-update' && data?.sessionId) {
    const historyVersion = conversations.get(id)?.get(data.sessionId)?.historyVersion;
    if (historyVersion) data = { ...data, historyVersion };
  }
  publishEvent(id, event, data);
}
const thresholdRevision = provider => appSettings.tools[provider || 'kiro']?.thresholdRevision ?? 0;
const cliThreshold = provider => appSettings.tools[provider || 'kiro']?.threshold ?? 80;
const { profile: sanitize } = createProfileQueries({ thresholdRevision, cliThreshold, runtimes, instanceHome, loginProcesses, acpProcesses, sessions, activeSessionIds, runner, queues: () => queueService, conversations, managedWorkspace });
const promptHistoryStore = createPromptHistoryStore(path.join(DATA, 'prompt-history.json'));
let sessionComponents;
const lifecycle = createSessionLifecycle({ durableTasks, projectStorage: createProjectStorage(DATA), adoptAttachmentAliases, listAttachments, readJson, writeJson,
  acquire: id => runtimeResources.acquire(id),
  conversationState, DATA, instances, conversations, sessions, acpProcesses, initializations,
  sessionBusy: (id, sid) => runner.busy(id, sid) || queueService?.busy(id, sid) || compactWaiters.has(`${id}:${sid}`),
  busy: id => runner.busy(id) || queueService?.busy(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`)),
  startAcp, reconnectSession, rpc, deleteAntigravitySession, listSavedSessions, saveConversations, checkpointConversations,
  publish: id => publish(id, 'conversations', sanitize(instances.get(id))),
  managedWorkspace, cleanupWorkspace, sessionRegistry, saveSessionRegistry,
  retention: () => appSettings.historyRetention,
  onMainChanged: () => expertSessions.mainChanged(),
  onArchived: (id, sid) => { queueService?.pause(id, sid); expertJobs.retire(id, sid); },
  onRemoved: (id, sid) => { expertJobs.retire(id, sid); queueService?.forget(id, sid); promptHistoryStore.remove(id, undefined, sid); sessionComponents?.onRemoved?.(id, sid); },
});
const sessionService = createSessionService({ newWorkspace, normalizeDirectory, ensureWorkspace, discardEmptyWorkspace, lifecycle, startAcp, providerSessions, conversations, sessions, sessionRegistry, saveSessionRegistry, rememberSession, saveConversations, publish, saveProfile: save, getDefaultTools: toolsService.getDefaultTools,
  hasRetainedBackground: (id, sid) => Boolean(durableTasks?.list(id, sid).length ||
    acpProcesses.get(id)?.listBackgroundTasks?.(sid)?.length),
  stopReply,
});
const modeService = createModeService({ runner, conversations, lifecycle, reconnectSession, rpc });
const modelService = createModelService({ runner, conversations, providerSessions, save, publish, lifecycle, reconnectSession, saveConversations });
const transferReferences = createTransferReferenceResolver(referencePathExists);
const transferContextPlan = createTransferContextPlanner({ transferReferences, readCompactedRollout });
const compactService = createCompactService({ transferReferences, runner, conversations, lifecycle, reconnectSession, operation, compaction, saveConversations, publish });
sessionComponents = await registerSessionComponents({
  DATA, conversations, publish, cancellingPrompts, lifecycle, runner, rpc, operation, queryAntigravityUsage,
  preferences: () => appSettings.sessionComponents,
});
const durableLaunch = durableTasks && createDurableTaskLaunch({
  store: durableTasks, createEndpoint: createTaskLaunchEndpoint, createMcpEndpoint: createTaskMcpEndpoint,
  getSession: (id, sid) => conversations.get(id)?.get(sid), isLocked: lifecycle.isLocked,
  executionEnvironment: id => agentEnv(instanceHome(id), Object.fromEntries(
    ['PATH', 'LANG', 'LC_ALL', 'CUDA_HOME', 'VIDEO_STUDIO_HOME', 'VIDEO_STUDIO_EPISODES_ROOT']
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]))),
  changed: (id, sessionId) => publish(id, 'acp-update', { sessionId, update: {
    sessionUpdate: 'session_info_update', _meta: { fox: { backgroundLifecycle: true } },
  } }),
});
const backgroundActivity = createBackgroundActivity({ conversations, acpProcesses, durableTasks,
  subscribed: () => Boolean(streams.get(SESSION_REPLY_STREAM)?.size),
  publish: sessions => publishEvent(SESSION_REPLY_STREAM, 'background', sessions),
});
function cleanDurableOutput() {
  try { durableTasks.cleanup(); }
  catch (error) { logRuntime({ source: 'background-work', event: 'cleanup-error', reason: error.message }); }
}
const durableCleanup = durableTasks && setInterval(cleanDurableOutput, 3600000).unref();
const publishTitle = rows => publishEvent(SESSION_REPLY_STREAM, 'session-titles', rows);
const sessionTags = createSessionTags({
  instances, conversations, lifecycle, saveConversations, catalog: conversationPersistence.tagCatalog,
  publish: state => publishEvent(SESSION_REPLY_STREAM, 'session-tags', state),
});
const expertSessions = createExpertSessions({
  sessionTags,
  publishTitle, acpProcesses, initializations, starts,
  instances, conversations, lifecycle, saveConversations,
  publishProfile: id => instances.has(id) && publish(id, 'conversations', sanitize(instances.get(id))),
  publishMain: value => publishEvent(SESSION_REPLY_STREAM, 'expert-session', value),
});
const expertSettings = createExpertSettings({
  sessions: expertSessions, instances, conversations, acpProcesses, durableTasks, mountContexts,
  startAcp, cliThreshold, videoEnabled: () => appSettings.videoTools === true, listTools: toolsService.list,
  readUsage: sessionComponents.readUsage, actions: () => actions,
  notifyWork(id, sid, modelChanged) {
    queueService.notifyWork(id, sid, modelChanged);
    publish(id, 'composer-settings', { sessionId: sid });
  },
});
const expertJobs = createExpertJobs({
  sessionTags,
  expertSettings, queueService: () => queueService,
  requestIdle: (id, sid) => queueService.requestIdle(id, sid),
  sessions: expertSessions, conversations, lifecycle, runner, startAcp, saveConversations, cancelTask, cancellingPrompts, promptKey,
  acpProcesses, durableTasks, readTranscriptPage: conversationPersistence.readTranscriptPage,
  activePrompt: entry => promptService.activePrompt(entry),
  prompt: (...args) => promptService.start(...args), steer: (...args) => steer(...args),
});
const expertBridge = createExpertBridge({
  expertSettings,
  sessions: expertSessions, jobs: expertJobs, cancellingPrompts, promptKey,
  createEndpoint: process.platform === 'linux' ? createTaskLaunchEndpoint : undefined,
});
const promptService = createPromptService({ expertBridge, checkWorkspace, durableLaunch, transferReferences, runner, promptBlocks, conversations, lifecycle, initializations, acpProcesses, reconnectSession, rpc, saveConversations, checkpointConversations, cancellingPrompts, publish, listTools: toolsService.listForPrompt, turnTiming, mountContexts });
const steer = createSteerAction({ runner, promptBlocks, conversations, providerTasks: createProviderTaskProtocol({ rpc, notify }), initializations, acpProcesses, hasActivePrompt, promptKey, cancellingPrompts });
queueService = createQueueService({ onIdle: expertJobs.dispatchQueued, cliThreshold, steer, runner, instances, conversations, lifecycle, modelService, compactService, promptService, sessionService, modeService, operation, saveConversations, publish, reconnectSession, startAcp });
const maintenance = createMaintenance({ collectAttachments, DATA, conversations, saveConversations, lifecycle, runtimes, appSettings });
const cleanupAttachments = maintenance.cleanupAttachments;
const runtimeResources = createRuntimeResources({
  processMaps: [acpProcesses, proxyProcesses, loginProcesses],
  subscribed: id => !!streams.get(id)?.size,
  busy: id => lifecycle.isLocked(id) || queueService.busy(id) || [...permissionRequests.values()].some(request => request.instanceId === id),
  releaseProfile: id => lifecycle.exclusive(id, async () => {
    if (starts.has(id)) await starts.get(id).catch(() => {});
    if (streams.get(id)?.size || runner.busy(id) || queueService.busy(id)) return;
    await stopAcpAndWait(id);
    stopChild(proxyProcesses, id); stopChild(loginProcesses, id);
    markDisconnected(id); publish(id, 'status', { status: 'stopped' });
  }),
  log: (id, error) => publish(id, 'log', { text: error.message }),
  idleMs: Number(process.env.FOX_IDLE_MS || 60000),
  graceMs: Number(process.env.FOX_GRACE_MS || 30000),
});
const accessToken = process.env.FOX_DESKTOP === '1' ? randomBytes(32).toString('hex') : null;
const backendDependencies = {
  accessToken, durableTasks, conversationState, profileState, readTranscriptPage: conversationPersistence.readTranscriptPage,
  ROOT, DATA, profileFiles, transferReferences, transferContextPlan, sharedWorkspace, newWorkspace, instances, streams, loginProcesses, proxyProcesses, acpProcesses, activeSessionIds, formDefaults, importingProfiles, instanceHome, ensureProfile, save, appSettings, SETTINGS_STORE, lifecycle, runtimeResources, runtimes, prepareKiro, applyProxy, cleanupAttachments, importProfile, conversations, sessions, saveConversations, sanitize, startAcp, abortStart, kiroModelRefreshes, kiroModels, rpc, rejectPending, hasActivePrompt, markDisconnected, publish, rememberSession, sessionRegistry, saveSessionRegistry, stopAcpAndWait, compactWaiters, starts, codexLogin, checkProxyConfig, startLogin, stopChild, initializations, reconnectSession, operation, promptKey, cancellingPrompts, notify, settleCancelledPrompt, permissionRequests, answerPermission, compaction, diagnostics, proxyDefaults, startProxy, managedWorkspace, cleanupWorkspace, runner, promptBlocks, promptService, modelService, modeService, compactService, sessionService, providerSessions, queueService, proxyDiagnostics, forgetProxyDiagnostics
};
const eventStreams = createEventStreams({ streams, runtimeResources, eventPackets, exists: id => instances.has(id) });
const actions = createBackendActions({ ...backendDependencies, expertJobs, expertSessions, publishTitle, mountedPathResolver, readAttachmentReferences: conversationPersistence.readAttachmentReferences, toolSettings, mountContexts, agentEnv, closeStreams: eventStreams.close });
const queries = createBackendQueries({ thresholdRevision, cliThreshold, ...backendDependencies, defaultImportPath: os.homedir(), machineId: machineSeed() });
const promptHistory = createPromptHistoryActions({ store: promptHistoryStore, instances });
const httpDrain = createHttpDrain(createHttpHandler({
  sessionTags,
  componentRoutes: [...componentRoutes, ...sessionComponents.routes],
  componentProfileRoutes: sessionComponents.profileRoutes,
  componentAvailability: () => ({ ...availability, ...sessionComponents.availability() }),
  toolsService, toolSettings, toolCatalogFields,
  ROOT, packedAssets, accessToken, promptHistory, actions, queries, eventStreams,
  mainBot: expertSessions.mainBot, conversationWriteStatus: conversationPersistence.writeStatus, backgroundActivity: backgroundActivity.list,
  orderProfiles: ids => { profileState.reorder(ids); save(); },
}));
const server = http.createServer(httpDrain.handle);
const HOST = process.env.HOST || '127.0.0.1';
await expertSessions.recover();
await expertJobs.start();
await queueService.start();
server.listen(PORT, HOST, () => {
  console.log(`FOX_READY:${server.address().port}${accessToken ? `:${accessToken}` : ''}`);
  checkpointConversations();
});
if (process.env.FOX_DESKTOP === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => process.emit('SIGTERM'));
}

const shutdown = createShutdown({
  onError: (name, error) => console.error(`退出清理失败 (${name})：`, error),
  stages: [
    ['http', () => httpDrain.close(server, eventStreams.closeAll)],
    ['experts', () => { expertJobs.shutdown(); return expertBridge.close(); }],
    ['runtime-resources', () => { runtimeResources.dispose(); for (const id of instances.keys()) queueService.forget(id); }],
    ['background-work', () => { backgroundActivity.dispose(); clearInterval(durableCleanup); return durableLaunch?.close(); }],
    ['session-components', () => sessionComponents.dispose?.()],
    ['maintenance', () => maintenance.dispose()],
    ['children', async () => {
      for (const map of [acpProcesses, proxyProcesses, loginProcesses]) for (const id of map.keys()) stopChild(map, id);
      for (const settle of compactWaiters.values()) settle({ status: 'unconfirmed', error: '应用正在退出' });
      await processes.shutdown();
    }],
    ['tasks', () => runner.settle()],
    ['expert-tasks', () => expertJobs.settle()],
    ['commit', () => saveConversations()],
    ['database', () => conversationPersistence.close()],
    ['logs', () => logRuntime.flush()],
  ],
});
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (shuttingDown) return; shuttingDown = true;
  logRuntime({ source: 'backend', event: 'stopping', signal });
  const failures = await shutdown();
  process.exit(failures.length ? 1 : 0);
});

}
