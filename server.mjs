import { createProviderRuntime } from './server/infrastructure/providers/runtime.mjs';
import { createRuntimeResources } from './server/infrastructure/processes/resources.mjs';
import { createQueueService } from './server/application/tasks/queue.mjs';
import { createSessionService } from './server/application/sessions/create.mjs';
import { createModelService } from './server/application/tasks/model.mjs';
import { createCompactService } from './server/application/tasks/compact.mjs';
import { createSessionRunner } from './server/application/tasks/session-runner.mjs';
import { createPromptService } from './server/application/tasks/prompt.mjs';
import { createCreditMeter } from './server/application/tasks/credit-meter.mjs';
import { createHttpHandler } from './server/transport/index.mjs';
import { createCompactionManager } from './server/compaction.mjs';
import { sessionWorkSettings } from './shared/policies/settings.js';
import { catalogModels } from './shared/policies/config-options.js';
import { collectAttachments } from './server/prompt-files.mjs';
import { createCodexLogin } from './server/providers/codex-login.mjs';
import { providerFor } from './shared/policies/providers.js';
import { lockStore } from './server/lock.mjs';
import { readJson, writeJson, createCheckpointWriter } from './server/storage.mjs';
import { createLoginManager } from './server/login.mjs';
import { createSessionLifecycle } from './server/session-lifecycle.mjs';
import { copySettings, normalizeCreationSettings } from './server/creation-settings.mjs';
import { createProfileStore } from './server/profiles.mjs';
import { createProxyManager } from './server/proxy-manager.mjs';
import { createAcpTransport } from './server/acp.mjs';
import { createRuntimeLog } from './server/runtime-log.mjs';
import { compactToolHistory } from './server/tool-history.mjs';
import http from 'node:http';
import { RuntimeManager } from './runtimes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProcessManager } from './server/processes.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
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
const STORE = path.join(DATA, 'instances.json');
const PORT = Number(process.env.PORT ?? 4177);
const instances = new Map();
const streams = new Map();
const loginProcesses = new Map();
const proxyProcesses = new Map();
const acpProcesses = new Map();
runtimes.inUse = name => [acpProcesses, loginProcesses, proxyProcesses].some(group => [...group.values()].some(child => {
  const binary = child.spawnfile || child.spawnargs?.[0] || '';
  return binary.startsWith(path.join(runtimes.root, name) + path.sep);
}));
const pending = new Map();
const promptKey = (id, sid) => `${id}:${sid}`;
const activeSessionIds = id => runner.list(id).filter(task => task.kind === 'prompt').map(task => task.sessionId);
const hasActivePrompt = (id, sid) => activeSessionIds(id).some(sessionId => sid === undefined || sessionId === sid);
let queueService;
const runner = createSessionRunner({ onChange(task) {
  if (task.kind === 'prompt') {
    publish(task.profileId, 'activity', { sessionId: task.sessionId, running: task.status === 'running' });
  }
  publish(task.profileId, 'task', task);
  queueService?.taskChanged(task);
} });

const compactWaiters = new Map();
const permissionRequests = new Map();
const cancellingPrompts = new Set();
const sessions = new Map();
const conversations = new Map(); // Durable conversations; runtime connection and archive state are independent.
const diagnostics = new Map();
const initializations = new Map();
const proxyDefaults = new Map();
const kiroModels = new Map();
const kiroModelRefreshes = new Map();
const importingProfiles = new Set();
const { instanceHome, sharedWorkspace, newWorkspace, ensureProfile, importProfile, sessionRegistry, saveSessionRegistry, managedWorkspace, cleanupWorkspace } = createProfileStore(DATA, importingProfiles);
const { rpc, notify, answerPermission, handleAcpLine, rejectPending, settleCancelledPrompt } = createAcpTransport({ acpProcesses, pending, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish, logRuntime });
const compaction = createCompactionManager({ waiters: compactWaiters, rpc, operation });

const { checkProxyConfig, startProxy, applyProxy, assertProxy, proxyDiagnostics, forgetProxyDiagnostics } = createProxyManager({ dataDirectory: DATA, runtimes, spawn, ensureProfile, proxyProcesses, proxyDefaults, publish, logRuntime,
  onFailure: (id, error) => {
    stopChild(acpProcesses, id, 'SIGKILL'); stopChild(loginProcesses, id, 'SIGKILL');
    markDisconnected(id);
    publish(id, 'log', { text: error.message });
    publish(id, 'status', { status: 'stopped', loginPending: false, error: error.message });
  },
});

const { initializeKiroCredentials, prepareKiro, startAcp, refreshKiroModels, reconnectSession, starts } = createProviderRuntime({ ensureProfile, runtimes, spawn, importingProfiles, acpProcesses, proxyProcesses, loginProcesses, sessions, conversations, initializations, diagnostics, kiroModels, kiroModelRefreshes, applyProxy, assertProxy, stopChild, markDisconnected, handleAcpLine, permissionRequests, compactWaiters, rpc, publish, rejectPending, rememberModelCatalog, requireSessionCapability, logRuntime });

const { startLogin: startKiroLogin } = createLoginManager({ loginProcesses, acpProcesses, sessions, instanceHome, prepareKiro, applyProxy, assertProxy, runtimes, publish, spawn });

const codexLogin = createCodexLogin({ spawn, runtimes, ensureProfile, instanceHome, applyProxy, assertProxy, loginProcesses, importingProfiles, publish, stopAcpAndWait, connected: id => acpProcesses.has(id) });
const startLogin = (item, options) => item.provider === 'codex' ? codexLogin.start(item) : startKiroLogin(item, options);
function operation(id, name) {
  return instances.get(id)?.provider === 'codex' ? ({ compact: 'session/compact', context: 'session/context', usage: 'account/usage' }[name]) : ({ compact: '_kiro/session/compact', context: '_kiro/session/context', usage: '_kiro/account/getUsage' }[name]);
}

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try { for (const item of JSON.parse(fs.readFileSync(STORE, 'utf8'))) instances.set(item.id, item); } catch {}
const SETTINGS_STORE = path.join(DATA, 'settings.json');
const appSettings = readJson(SETTINGS_STORE, {});
const CHAT_STORE = path.join(DATA, 'sessions.json');
try {
  for (const [id, entries, active] of JSON.parse(fs.readFileSync(CHAT_STORE, 'utf8'))) {
    if (!instances.has(id)) continue;
    conversations.set(id, new Map(entries.map(entry => [entry.sessionId, { ...entry, events: compactToolHistory(entry.events || []), disconnected: true }])));
    if (active && conversations.get(id).has(active) && !conversations.get(id).get(active).archivedAt) sessions.set(id, active);
  }
} catch {}
const chatWriter = createCheckpointWriter(CHAT_STORE);
function conversationSnapshot() {
  return [...conversations].filter(([id]) => instances.has(id)).map(([id, entries]) => [id, [...entries.values()].map(({ restoring, ...entry }) => entry), sessions.get(id)]);
}
function saveConversations() { chatWriter.save(conversationSnapshot()); }
normalizeCreationSettings(appSettings, instances);
const formDefaults = appSettings.creationDefaults;
writeJson(SETTINGS_STORE, appSettings); save(); saveConversations();
let chatSaveTimer;
function checkpointConversations() {
  if (chatSaveTimer) return;
  chatSaveTimer = setTimeout(() => { chatSaveTimer = null; void chatWriter.checkpoint(conversationSnapshot()); }, 500);
  chatSaveTimer.unref();
}


function save() { writeJson(STORE, [...instances.values()]); }
function publish(id, event, data) {
  if (['acp-update', 'conversations', 'status'].includes(event)) checkpointConversations();
  const listeners = streams.get(id);
  if (!listeners?.size) return;
  const packet = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const response of listeners) {
    if (response.destroyed) { listeners.delete(response); continue; }
    // Reconnect and replay durable history instead of retaining an unbounded queue.
    if (response.writableLength > 1024 * 1024) { response.destroy(); listeners.delete(response); continue; }
    response.write(packet);
  }
}
function sanitize(item) {
  return { ...item, provider: providerFor(item).id, resolvedCliPath: item.provider === 'codex' ? (item.codexPath !== 'codex' ? item.codexPath : runtimes.records.codex?.current ? runtimes.binary('codex') : null) : null, platform: process.platform, resolvedKiroPath: item.kiroPath && item.kiroPath !== 'kiro-cli' ? item.kiroPath : (runtimes.records['kiro-cli']?.current ? runtimes.binary('kiro-cli') : null), home: instanceHome(item.id), proxyUri: '', proxyConfigured: Boolean(item.proxyUri), proxyType: item.proxyUri?.includes('"hysteria2"') || item.proxyUri?.startsWith('hy2:') || item.proxyUri?.startsWith('hysteria2:') ? 'Hysteria2' : item.proxyUri ? 'Shadowsocks' : '',
    loginPending: loginProcesses.has(item.id), status: acpProcesses.has(item.id) ? 'running' : loginProcesses.has(item.id) ? 'login' : 'stopped',
    sessionId: sessions.get(item.id) || null, activeSessionIds: activeSessionIds(item.id), tasks: runner.list(item.id), queues: queueService?.list(item.id) || [], conversations: [...(conversations.get(item.id)?.values() || [])].filter(entry => !entry.archivedAt).map(({ events, continuation, ...entry }) => ({ ...entry, canCleanWorkspace: managedWorkspace(entry.cwd) })) };
}
function stopChild(map, id, signal = 'SIGTERM') { if (map === acpProcesses) rejectPending(id, new Error('Kiro ACP 已断开')); const child = map.get(id); if (child) { child.kill(signal); map.delete(id); } }
function rememberModelCatalog(provider, data) {
  const options = catalogModels(data.configOptions);
  if (!options.length) return;
  appSettings.modelCatalogs ||= {};
  if (JSON.stringify(appSettings.modelCatalogs[provider]) === JSON.stringify(options)) return;
  appSettings.modelCatalogs[provider] = options;
  writeJson(SETTINGS_STORE, appSettings);
}
// Default names continue one global sequence, across every CLI and account.
function nextSessionTitle() {
  let max = 0;
  for (const rows of conversations.values()) for (const row of rows.values()) max = Math.max(max, Number(/^会话 (\d+)$/.exec(row.title || '')?.[1]) || 0);
  return `会话 ${max + 1}`;
}
function rememberSession(id, created) {
  if (!conversations.has(id)) conversations.set(id, new Map());
  const entry = { sessionId: created.sessionId, title: nextSessionTitle(), cwd: created.cwd, createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), session: created, events: [], settings: copySettings(instances.get(id).settings), workState: sessionWorkSettings(instances.get(id).settings) };
  conversations.get(id).set(created.sessionId, entry);
  sessions.set(id, created.sessionId);
  publish(id, 'conversations', sanitize(instances.get(id)));
  return entry;
}
function markDisconnected(id) {
  for (const entry of conversations.get(id)?.values() || []) entry.disconnected = true;
}
async function stopAcpAndWait(id, map = acpProcesses) {
  const child = map.get(id);
  if (!child) return;
  if (child.exitCode != null || child.signalCode != null) { stopChild(map, id); return; }
  await new Promise(resolve => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    stopChild(map, id);
  });
}
function requireSessionCapability(id, name) {
  const caps = initializations.get(id)?.agentCapabilities;
  if (!(name === 'load' ? caps?.loadSession : caps?.sessionCapabilities?.[name])) throw new Error(`当前 CLI 不支持会话 ${name}`);
}
async function listSavedSessions(id) {
  requireSessionCapability(id, 'list');
  const all = []; let cursor;
  do {
    const result = await rpc(id, 'session/list', { ...(cursor ? { cursor } : {}), _meta: { kiro: { scope: 'user' } } });
    all.push(...(result.sessions || []));
    if (result.nextCursor && result.nextCursor === cursor) throw new Error('会话列表分页异常');
    cursor = result.nextCursor;
  } while (cursor);
  return all;
}
const lifecycle = createSessionLifecycle({
  DATA, instances, conversations, sessions, acpProcesses, initializations,
  sessionBusy: (id, sid) => runner.busy(id, sid) || queueService?.busy(id, sid) || compactWaiters.has(`${id}:${sid}`),
  busy: id => runner.busy(id) || queueService?.busy(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`)),
  startAcp, reconnectSession, rpc, listSavedSessions, saveConversations,
  publish: id => publish(id, 'conversations', sanitize(instances.get(id))),
  managedWorkspace, cleanupWorkspace, sessionRegistry, saveSessionRegistry,
  retention: () => appSettings.historyRetention,
  onArchived: (id, sid) => queueService?.pause(id, sid),
  onRemoved: (id, sid) => queueService?.forget(id, sid),
});
const sessionService = createSessionService({ newWorkspace, lifecycle, startAcp, kiroModelRefreshes, conversations, sessions, kiroModels, rpc, sessionRegistry, saveSessionRegistry, rememberSession, saveConversations, publish });
const modelService = createModelService({ runner, conversations, acpProcesses, rpc, save, kiroModelRefreshes, kiroModels, publish, lifecycle, reconnectSession, saveConversations });
const creditMeter = createCreditMeter({ rpc, operation, instances, saveConversations, publish });
const compactService = createCompactService({ creditMeter, runner, conversations, lifecycle, reconnectSession, initializations, operation, compaction, saveConversations, publish });
const promptService = createPromptService({ creditMeter, runner, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations, cancellingPrompts, publish });
queueService = createQueueService({ runner, instances, conversations, lifecycle, modelService, compactService, promptService, sessionService, rpc, operation, initializations, saveConversations, publish, reconnectSession, startAcp });
function cleanupAttachments() {
  const result = { cleaned: 0, bytes: 0, errors: [] };
  try {
    const next = collectAttachments(DATA, [...conversations.values()].flatMap(rows => [...rows.values()]));
    result.cleaned += next.cleaned; result.bytes += next.bytes; result.errors.push(...next.errors);
  } catch (error) { result.errors.push(error.message); }
  if (result.cleaned) saveConversations();
  return result;
}
const historyMaintenance = setInterval(() => { cleanupAttachments(); void lifecycle.cleanup().catch(error => console.error('历史清理失败：', error.message)); }, 60 * 60 * 1000);
historyMaintenance.unref();
setTimeout(() => { cleanupAttachments(); void lifecycle.cleanup().catch(error => console.error('历史清理失败：', error.message)); }, 10000).unref();
const runtimeResources = createRuntimeResources({
  processMaps: [acpProcesses, proxyProcesses, loginProcesses],
  subscribed: id => !!streams.get(id)?.size,
  busy: id => lifecycle.isLocked(id) || runner.busy(id) || queueService.busy(id),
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
let initialRuntimeMaintenance = true;
const runtimeMaintenance = setInterval(() => {
  for (const { name, versions, busy } of runtimes.status()) {
    if (busy || runtimes.repairs.has(name) || (!initialRuntimeMaintenance && versions.length <= 4)) continue;
    try { runtimes.prune(name); } catch (error) { console.error('版本清理失败：' + error.message); }
  }
  initialRuntimeMaintenance = false;
}, 30000);
runtimeMaintenance.unref();
const server = http.createServer(createHttpHandler({
  ROOT, DATA, sharedWorkspace, newWorkspace, instances, streams, loginProcesses, proxyProcesses, acpProcesses, activeSessionIds, formDefaults, importingProfiles, instanceHome, ensureProfile, initializeKiroCredentials, save, appSettings, SETTINGS_STORE, lifecycle, runtimeResources, runtimes, prepareKiro, cleanupAttachments, importProfile, conversations, sessions, saveConversations, sanitize, startAcp, kiroModelRefreshes, kiroModels, rpc, hasActivePrompt, markDisconnected, publish, rememberSession, sessionRegistry, saveSessionRegistry, stopAcpAndWait, compactWaiters, starts, codexLogin, checkProxyConfig, startLogin, stopChild, initializations, reconnectSession, operation, promptKey, cancellingPrompts, notify, settleCancelledPrompt, permissionRequests, answerPermission, compaction, refreshKiroModels, diagnostics, proxyDefaults, startProxy, managedWorkspace, cleanupWorkspace, runner, promptService, modelService, compactService, sessionService, queueService, proxyDiagnostics, forgetProxyDiagnostics
}));
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => console.log(`FOX_READY:${server.address().port}`));
if (process.env.FOX_DESKTOP === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => process.emit('SIGTERM'));
}

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (shuttingDown) return; shuttingDown = true;
  logRuntime({ source: 'backend', event: 'stopping', signal });
  runtimeResources.dispose(); clearInterval(runtimeMaintenance); clearInterval(historyMaintenance); clearTimeout(chatSaveTimer); saveConversations();
  for (const map of [acpProcesses, proxyProcesses, loginProcesses]) for (const id of map.keys()) stopChild(map, id);
  server.close();
  await processes.shutdown();
  await logRuntime.flush();
  process.exit(0);
});
