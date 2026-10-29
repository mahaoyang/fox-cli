import { createCompactionManager } from './server/compaction.mjs';
import appInfo from './shared/app-info.cjs';
import appUpdate from './shared/app-update.cjs';
import { openInFileManager } from './server/file-manager.mjs';
import { liveSettingPatch, sessionWorkSettings } from './public/modules/setting-schema.js';
import { readCliLogs } from './server/cli-logs.mjs';
import { exportProfile, validateProfileBundle, restoreProfile } from './server/profile-transfer.mjs';
import { catalogModels } from './public/modules/config-options.js';
import { continuationContext, transferContext, moveTransferFiles } from './server/session-transfer.mjs';
import { addFile, searchFiles, previewFile, promptBlocks, collectAttachments } from './server/prompt-files.mjs';
import { previewMessages } from './public/modules/history-preview.js';
import { createCodexAdapter } from './server/providers/codex.mjs';
import { createCodexLogin } from './server/providers/codex-login.mjs';
import { providerFor, providers, extensions } from './public/modules/providers.js';
import { lockStore } from './server/lock.mjs';
import { normalizeDirectory } from './shared/paths.mjs';
import { readJson, writeJson, createCheckpointWriter } from './server/storage.mjs';
import { uniqueProfileName, defaultProfileName } from './public/modules/names.js';
import { createLoginManager } from './server/login.mjs';
import { sendJson, body, mime } from './server/http.mjs';
import { createSessionLifecycle, validateRetention } from './server/session-lifecycle.mjs';
import { effortOption, effortChoices } from './public/modules/reasoning.js';
import { copySettings, migrateCreationSettings } from './server/creation-settings.mjs';
import { createProfileStore } from './server/profiles.mjs';
import { parseProxy, waitForPort } from './server/proxy.mjs';
import { createProxyManager } from './server/proxy-manager.mjs';
import { createAcpTransport } from './server/acp.mjs';
import http from 'node:http';
import { createSimulation } from './simulation.mjs';
import { proxyNodes, exitInfo } from './proxy-tools.mjs';
import { RuntimeManager } from './runtimes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProcessManager } from './server/processes.mjs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// Desktop retains the established store path so upgrades keep existing user data.
// Browser/Web runs get their own store by default and can never contend with it.
const defaultDataDirectory = process.env.FOX_DESKTOP === '1' ? '.fox-cli-manager' : '.fox-cli-manager-web';
const DATA = process.env.FOX_DATA_DIR || path.join(os.homedir(), defaultDataDirectory);
lockStore(DATA);
const processes = createProcessManager(DATA);
const spawn = processes.spawn;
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
for (const { name } of runtimes.status()) runtimes.prune(name);
const pending = new Map();
const activePrompts = new Map(); // One task per session; CLI processes remain shared per profile.
const promptKey = (id, sid) => `${id}:${sid}`;
const activeSessionIds = id => [...activePrompts].filter(([key]) => key.startsWith(`${id}:`)).map(([, sid]) => sid);
const hasActivePrompt = id => activeSessionIds(id).length > 0;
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
const { instanceHome, ensureProfile, importProfile, sessionRegistry, saveSessionRegistry, managedWorkspace, cleanupWorkspace } = createProfileStore(DATA, importingProfiles);
const { rpc, notify, answerPermission, handleAcpLine, rejectPending } = createAcpTransport({ acpProcesses, pending, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish });
const compaction = createCompactionManager({ waiters: compactWaiters, rpc, operation });

const { checkProxyConfig, startProxy, applyProxy, assertProxy } = createProxyManager({ dataDirectory: DATA, runtimes, spawn, ensureProfile, proxyProcesses, proxyDefaults, publish,
  onFailure: (id, error) => {
    stopChild(acpProcesses, id, 'SIGKILL'); stopChild(loginProcesses, id, 'SIGKILL');
    markDisconnected(id);
    publish(id, 'log', { text: error.message });
    publish(id, 'status', { status: 'stopped', loginPending: false, error: error.message });
  },
});

const { startLogin: startKiroLogin } = createLoginManager({ loginProcesses, acpProcesses, sessions, instanceHome, prepareKiro, applyProxy, assertProxy, runtimes, publish, spawn });

const codexLogin = createCodexLogin({ spawn, runtimes, ensureProfile, instanceHome, applyProxy, assertProxy, loginProcesses, importingProfiles, publish, stopAcpAndWait, connected: id => acpProcesses.has(id) });
const startLogin = (item, options) => item.provider === 'codex' ? codexLogin.start(item) : startKiroLogin(item, options);
function operation(id, name) {
  return instances.get(id)?.provider === 'codex' ? ({ compact: 'session/compact', context: 'session/context', usage: 'account/usage' }[name]) : ({ compact: '_kiro/session/compact', context: '_kiro/session/context', usage: '_kiro/account/getUsage' }[name]);
}

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try { for (const item of JSON.parse(fs.readFileSync(STORE, 'utf8'))) instances.set(item.id, item); } catch {}
const DEFAULTS_STORE = path.join(DATA, 'defaults.json');
const legacyDefaults = readJson(DEFAULTS_STORE, {});
const SETTINGS_STORE = path.join(DATA, 'settings.json');
const appSettings = readJson(SETTINGS_STORE, {});
const CHAT_STORE = path.join(DATA, 'sessions.json');
try {
  for (const [id, entries, active] of JSON.parse(fs.readFileSync(CHAT_STORE, 'utf8'))) {
    if (!instances.has(id)) continue;
    conversations.set(id, new Map(entries.map(entry => [entry.sessionId, { ...entry, disconnected: true }])));
    if (active && conversations.get(id).has(active) && !conversations.get(id).get(active).archivedAt) sessions.set(id, active);
  }
} catch {}
const chatWriter = createCheckpointWriter(CHAT_STORE);
function conversationSnapshot() {
  return [...conversations].filter(([id]) => instances.has(id)).map(([id, entries]) => [id, [...entries.values()].map(({ restoring, ...entry }) => entry), sessions.get(id)]);
}
function saveConversations() { chatWriter.save(conversationSnapshot()); }
migrateCreationSettings(appSettings, instances, conversations, legacyDefaults);
const formDefaults = appSettings.creationDefaults;
writeJson(SETTINGS_STORE, appSettings); save(); saveConversations();
if (fs.existsSync(DEFAULTS_STORE)) fs.rmSync(DEFAULTS_STORE);
let chatSaveTimer;


function save() { writeJson(STORE, [...instances.values()]); }
function publish(id, event, data) {
  if (['acp-update', 'conversations', 'status'].includes(event) && !chatSaveTimer) { chatSaveTimer = setTimeout(() => { chatSaveTimer = null; void chatWriter.checkpoint(conversationSnapshot()); }, 200); chatSaveTimer.unref(); }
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
    sessionId: sessions.get(item.id) || null, activeSessionIds: activeSessionIds(item.id), conversations: [...(conversations.get(item.id)?.values() || [])].filter(entry => !entry.archivedAt).map(({ events, continuation, ...entry }) => ({ ...entry, canCleanWorkspace: managedWorkspace(item.id, entry.cwd) })) };
}
function stopChild(map, id, signal = 'SIGTERM') { if (map === acpProcesses) rejectPending(id, new Error('Kiro ACP 已断开')); const child = map.get(id); if (child) { child.kill(signal); map.delete(id); } }
async function initializeKiroCredentials(item, home) {
  const env = { ...ensureProfile(item.id), HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), KIRO_HOME: path.join(home, '.kiro'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share') };
  for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.KIRO_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  await prepareKiro(item, env, true);
}
async function prepareKiro(item, env, initialize = false) {
  const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
  env.PATH = path.dirname(binary) + path.delimiter + (process.env.PATH || '');
  if (!initialize && item.kiroPath && item.kiroPath !== 'kiro-cli') return;
  await new Promise((resolve, reject) => {
    const child = spawn(binary, ['settings', 'app.disableAutoupdates', 'true'], { env, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('关闭 Kiro 自动更新超时')); }, 15000);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('无法关闭 Kiro 自动更新')); });
  });
}
const starts = new Map();
async function startAcp(item) {
  if (importingProfiles.has(item.id)) throw new Error('配置正在导入，请稍后连接');
  if (starts.has(item.id)) return starts.get(item.id);
  const task = startAcpOnce(item); starts.set(item.id, task);
  try { return await task; } finally { starts.delete(item.id); }
}
async function startAcpOnce(item) {
  if (item.proxyUri && !item.simulation && (item.proxyEnabled === false || (acpProcesses.has(item.id) && !proxyProcesses.has(item.id)))) {
    stopChild(acpProcesses, item.id); stopChild(loginProcesses, item.id); markDisconnected(item.id);
    throw new Error('代理已暂停或中断，此配置禁止直连，请启用代理后重连');
  }
  if (acpProcesses.has(item.id)) return { sessionId: sessions.get(item.id) };
  if (item.simulation) {
    const child = createSimulation(packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })), [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session));
    if (item.provider === 'codex') {
      const call = child.call;
      child.call = async (method, params) => {
        const result = await call(({ 'session/compact': '_kiro/session/compact', 'session/context': '_kiro/session/context', 'account/usage': '_kiro/account/getUsage' })[method] || method, params);
        if (method === 'initialize') { result.agentInfo.name = 'Codex · 测试模式'; result.agentCapabilities._meta.fox = { extensionMethods: ['session/compact','session/context','_session/steer'] }; }
        return result;
      };
    }
    acpProcesses.set(item.id, child);
    child.on('exit', () => { if (acpProcesses.get(item.id) === child) { acpProcesses.delete(item.id); markDisconnected(item.id); } });
    const init = await child.call('initialize', {});
    initializations.set(item.id, init);
    publish(item.id, 'status', { status: 'running', init });
    return { init };
  }
  const env = ensureProfile(item.id);
  diagnostics.delete(item.id);
  kiroModels.delete(item.id);
  kiroModelRefreshes.delete(item.id);
  await applyProxy(item, env);
  if (item.provider !== 'codex') await prepareKiro(item, env);
  if (item.provider === 'codex') return startCodex(item, env);
  const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
  assertProxy(item, env);
  const p = spawn(binary, ['acp', '--agent-engine=v3'], { cwd: item.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  p.modelEnvironment = env;
  p.on('error', error => {
    acpProcesses.delete(item.id);
    for (const [key, request] of pending) if (request.instanceId === item.id) { pending.delete(key); request.reject(error); }
    publish(item.id, 'log', { text: `无法启动 Kiro CLI：${error.message}` });
  });
  let buffer = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', chunk => { buffer += chunk.toString(); let i; while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); handleAcpLine(item.id, line); } });
  readCliLogs(p.stderr, text => { diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
  p.on('exit', code => { if (acpProcesses.get(item.id) !== p) return; rejectPending(item.id, new Error(`Kiro ACP 已退出 (${code})：${diagnostics.get(item.id) || ''}`)); acpProcesses.delete(item.id); markDisconnected(item.id); publish(item.id, 'status', { status: 'stopped', code }); });
  acpProcesses.set(item.id, p);
  try {
    const init = await rpc(item.id, 'initialize', { protocolVersion: 1, clientInfo: { name: 'Fox CLI Manager', version: appInfo.version }, clientCapabilities: { _meta: { kiro: { openExternalUrl: true } } } });
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    const refresh = refreshKiroModels(item, env, p);
    kiroModelRefreshes.set(item.id, refresh);
    void refresh.finally(() => { if (kiroModelRefreshes.get(item.id) === refresh) kiroModelRefreshes.delete(item.id); });
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
function rememberModelCatalog(provider, data) {
  const options = catalogModels(data.configOptions);
  if (!options.length) return;
  appSettings.modelCatalogs ||= {};
  if (JSON.stringify(appSettings.modelCatalogs[provider]) === JSON.stringify(options)) return;
  appSettings.modelCatalogs[provider] = options;
  writeJson(SETTINGS_STORE, appSettings);
}
async function refreshKiroModels(item, env, processRef) {
  try {
    const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
    assertProxy(item, env);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(binary, ['chat', '--list-models', '--format', 'json', '--agent-engine', 'v3'], { cwd: item.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', error = '';
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('模型列表查询超时')); }, 20000);
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { error = (error + chunk).slice(-2000); });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('close', code => { clearTimeout(timer); if (code !== 0) return reject(new Error(error || `模型列表查询失败 (${code})`)); try { resolve(JSON.parse(output)); } catch { reject(new Error('模型列表格式无效')); } });
    });
    if (acpProcesses.get(item.id) !== processRef) return;
    const options = (result.models || []).filter(m => m.model_id).map(m => ({ value: m.model_id, name: m.model_name || m.model_id, description: m.description || '', _meta: { kiro: { rateMultiplier: m.rate_multiplier, rateUnit: m.rate_unit } } }));
    const requested = item.settings.model;
    const currentValue = options.some(o => o.value === requested) ? requested : options.some(o => o.value === result.default_model) ? result.default_model : options[0]?.value;
    const data = { configOptions: [{ id: 'model', name: '模型', type: 'select', currentValue, options }] };
    rememberModelCatalog('kiro', data); kiroModels.set(item.id, data); publish(item.id, 'model-options', data);
  } catch (error) { if (acpProcesses.get(item.id) === processRef) publish(item.id, 'log', { text: `Kiro 模型列表查询失败：${error.message}` }); }
}
async function startCodex(item, env) {
  const binary = await runtimes.resolve('codex', item.codexPath);
  assertProxy(item, env);
  const child = spawn(binary, ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"'], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
  readCliLogs(child.stderr, text => { diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
  const adapter = createCodexAdapter(child, {
    emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    initialSessions: [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session),
    trustSession: sid => conversations.get(item.id)?.get(sid)?.trustAllTools === true,
    permission: packet => { permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId }); publish(item.id, 'permission', packet); },
    notification: (method, params) => { if (method === 'fox/modelOptions') { rememberModelCatalog('codex', params); const option = params.configOptions?.find(o => o.id === 'model'); if (option?.options?.some(o => o.value === item.settings.model)) option.currentValue = item.settings.model; publish(item.id, 'model-options', params); } },
    log: text => publish(item.id, 'log', { text }),
  });
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('Codex 已断开')); acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize'); initializations.set(item.id, init);
    publish(item.id, 'initialized', init); publish(item.id, 'status', { status: 'running', init }); return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}

function rememberSession(id, created) {
  if (!conversations.has(id)) conversations.set(id, new Map());
  const entry = { sessionId: created.sessionId, title: `会话 ${conversations.get(id).size + 1}`, cwd: created.cwd, createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), session: created, events: [], settings: copySettings(instances.get(id).settings), workState: sessionWorkSettings(instances.get(id).settings) };
  conversations.get(id).set(created.sessionId, entry);
  sessions.set(id, created.sessionId);
  publish(id, 'conversations', sanitize(instances.get(id)));
  return entry;
}
function markDisconnected(id) {
  for (const entry of conversations.get(id)?.values() || []) entry.disconnected = true;
}
async function reconnectSession(id, entry) {
  if (!entry?.disconnected || !acpProcesses.has(id)) return;
  requireSessionCapability(id, 'load');
  if (entry.continuation && !entry.continuationVersion) { entry.continuation = continuationContext(entry); entry.continuationVersion = 1; }
  const previousEvents = entry.events;
  entry.events = [];
  entry.restoring = true;
  try {
    const savedModel = entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue;
    const savedOptions = entry.session?.configOptions || [];
    entry.session = { ...await rpc(id, 'session/load', { sessionId: entry.sessionId, nativeSessionId: entry.session?.nativeSessionId, reasoningEffort: effortOption(entry.session?.configOptions)?.currentValue || entry.settings?.reasoningEffort || undefined, model: entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue, allowEmpty: previousEvents.length === 0 || Boolean(entry.continuation), cwd: entry.cwd, mcpServers: [], ...(entry.trustAllTools === true ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}) }), sessionId: entry.sessionId, cwd: entry.cwd };
    const modelOption = entry.session.configOptions?.find(o => o.id === 'model');
    if (savedModel && modelOption && (modelOption.options || []).flatMap(o => o.options || [o]).some(o => o.value === savedModel) && modelOption.currentValue !== savedModel) {
      const result = await rpc(id, 'session/set_config_option', { sessionId: entry.sessionId, configId: 'model', value: savedModel });
      if (result.configOptions) entry.session.configOptions = result.configOptions;
    }
    for (const saved of savedOptions.filter(o => o.id !== 'model')) {
      const option = entry.session.configOptions?.find(o => o.id === saved.id);
      if (option && option.currentValue !== saved.currentValue && (option.options || []).flatMap(o => o.options || [o]).some(o => o.value === saved.currentValue)) {
        const result = await rpc(id, 'session/set_config_option', { sessionId: entry.sessionId, configId: saved.id, value: saved.currentValue });
        if (result.configOptions) entry.session.configOptions = result.configOptions;
      }
    }
    entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || '';
    entry.settings.reasoningEffort = effortOption(entry.session.configOptions)?.currentValue || '';
    if (previousEvents.length) entry.events = previousEvents;
    delete entry.disconnected;
  } catch (error) { entry.events = previousEvents; throw error; }
  finally { delete entry.restoring; }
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
  busy: id => hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`)),
  startAcp, reconnectSession, rpc, listSavedSessions, saveConversations,
  publish: id => publish(id, 'conversations', sanitize(instances.get(id))),
  managedWorkspace, cleanupWorkspace, sessionRegistry, saveSessionRegistry,
  retention: () => appSettings.historyRetention,
});
function cleanupAttachments() {
  const result = { cleaned: 0, bytes: 0, errors: [] };
  for (const id of instances.keys()) {
    try {
      const next = collectAttachments(instanceHome(id), conversations.get(id)?.values() || []);
      result.cleaned += next.cleaned; result.bytes += next.bytes; result.errors.push(...next.errors);
    } catch (error) { result.errors.push(error.message); }
  }
  if (result.cleaned) saveConversations();
  return result;
}
const historyMaintenance = setInterval(() => { cleanupAttachments(); void lifecycle.cleanup().catch(error => console.error('历史清理失败：', error.message)); }, 60 * 60 * 1000);
historyMaintenance.unref();
setTimeout(() => { cleanupAttachments(); void lifecycle.cleanup().catch(error => console.error('历史清理失败：', error.message)); }, 10000).unref();
const leases = new Map();
const releasingProfiles = new Set();
const switchedAway = new Set();
const IDLE_MS = Number(process.env.FOX_IDLE_MS || 60000);
const GRACE_MS = Number(process.env.FOX_GRACE_MS || 30000);
async function releaseProfile(id) {
  if (lifecycle.isLocked(id)) return;
  if (starts.has(id)) await starts.get(id).catch(() => {});
  if (streams.get(id)?.size || hasActivePrompt(id)) return;
  await stopAcpAndWait(id);
  stopChild(proxyProcesses, id); stopChild(loginProcesses, id);
  markDisconnected(id); publish(id, 'status', { status: 'stopped' });
}
const runtimeMaintenance = setInterval(() => {
  for (const { name, versions, busy } of runtimes.status()) {
    if (busy || runtimes.repairs.has(name) || versions.length <= 4) continue;
    try { runtimes.prune(name); } catch (error) { console.error('版本清理失败：' + error.message); }
  }
}, 30000);
runtimeMaintenance.unref();
const reaper = setInterval(() => {
  for (const id of new Set([...acpProcesses.keys(), ...proxyProcesses.keys(), ...loginProcesses.keys()])) {
    if (releasingProfiles.has(id)) continue;
    if (streams.get(id)?.size) { leases.delete(id); continue; }
    if (lifecycle.isLocked(id) || hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(id + ':'))) { leases.set(id, Date.now() + IDLE_MS); continue; }
    if (!leases.has(id)) leases.set(id, Date.now() + GRACE_MS);
    if (Date.now() < leases.get(id)) continue;
    leases.delete(id);
    releasingProfiles.add(id);
    void releaseProfile(id).catch(error => publish(id, 'log', { text: error.message })).finally(() => releasingProfiles.delete(id));
  }
}, 1000);
reaper.unref();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'PUT' && url.pathname === '/api/order/instances') {
    try {
      const { ids } = await body(req);
      const visible = [...instances.values()].filter(item => !item.archived);
      if (!Array.isArray(ids) || ids.length !== visible.length || new Set(ids).size !== ids.length || ids.some(id => !visible.some(item => item.id === id))) return sendJson(res, 400, { error: '配置排序数据无效' });
      const order = new Map(ids.map((id, index) => [id, index]));
      const sorted = [...instances.values()].sort((a, b) => {
        if (Boolean(a.archived) !== Boolean(b.archived)) return a.archived ? 1 : -1;
        return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
      });
      instances.clear();
      for (const item of sorted) instances.set(item.id, item);
      save(); // instances.json is an atomic, ID-stable ordered array.
      return sendJson(res, 200, { ok: true });
    } catch (error) { return sendJson(res, 400, { error: error.message || String(error) }); }
  }
  if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, { instances: [...instances.values()].filter(item => !item.archived).map(sanitize), formDefaults, dataDir: DATA, defaultImportPath: os.homedir() });
  if (req.method === 'GET' && url.pathname.startsWith('/api/events/')) {
    const id = url.pathname.split('/').pop(); if (!instances.has(id)) return sendJson(res, 404, { error: '实例不存在' });
    req.socket.setNoDelay(true);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    res.flushHeaders(); res.write(`event: ready\ndata: ${JSON.stringify({ status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id), activeSessionIds: activeSessionIds(id) })}\n\n`);
    if (!streams.has(id)) streams.set(id, new Set()); streams.get(id).add(res); leases.delete(id); switchedAway.delete(id); res.on('close', () => { streams.get(id)?.delete(res); if (!streams.get(id)?.size) { streams.delete(id); if (instances.has(id)) leases.set(id, Date.now() + (switchedAway.has(id) ? IDLE_MS : GRACE_MS)); } }); return;
  }
  const match = url.pathname.match(/^\/api\/instances\/([^/]+)(?:\/(.*))?$/);
  try {
    if (url.pathname === '/api/profile-transfer' && req.method === 'GET') {
      const profiles = [...instances.values()].filter(item => !item.archived);
      if (profiles.some(item => importingProfiles.has(item.id) || loginProcesses.has(item.id))) throw new Error('账号正在登录或导入，请完成后再导出');
      return sendJson(res, 200, { format: 'fox-cli-profiles', version: 1, profiles: profiles.map(item => exportProfile(item, instanceHome(item.id))) });
    }
    if (url.pathname === '/api/profile-transfer' && req.method === 'POST') {
      const profiles = validateProfileBundle(await body(req, 20_000_000));
      for (const profile of profiles) if (profile.proxyUri) profile.proxyUri = JSON.stringify(parseProxy(profile.proxyUri));
      const created = [];
      try {
        for (const profile of profiles) {
          const id = randomUUID().slice(0, 8);
          const item = { id, name: uniqueProfileName(profile.name, [...instances.values(), ...created]), provider: profile.provider, settings: profile.settings, proxyUri: profile.proxyUri, proxyEnabled: profile.proxyEnabled, codexPath: 'codex', kiroPath: 'kiro-cli', singboxPath: 'sing-box', simulation: false, cwd: path.join(instanceHome(id), 'workspace') };
          created.push(item);
          ensureProfile(id); await restoreProfile(profile, instanceHome(id), stage => initializeKiroCredentials(item, stage));
        }
        for (const item of created) instances.set(item.id, item);
        save();
      } catch (error) {
        for (const item of created) { instances.delete(item.id); fs.rmSync(instanceHome(item.id), { recursive: true, force: true }); }
        throw error;
      }
      return sendJson(res, 201, { imported: created.length });
    }
    if (url.pathname === '/api/app-update' && req.method === 'GET') return sendJson(res, 200, { current: appInfo.version });
    if (url.pathname === '/api/app-update/check' && req.method === 'POST') return sendJson(res, 200, await appUpdate.checkUpdate(appInfo.version));
    if (url.pathname === '/api/settings') {
      if (req.method === 'GET') return sendJson(res, 200, { settings: appSettings });
      if (req.method === 'PATCH') {
        const data = await body(req);
        const cleanup = { ...appSettings.cleanup };
        for (const key of ['packages', 'orphans', 'versions', 'attachments']) {
          if (typeof data.cleanup?.[key] === 'boolean') cleanup[key] = data.cleanup[key];
        }
        const historyRetention = data.historyRetention ? validateRetention({ ...appSettings.historyRetention, ...data.historyRetention }) : appSettings.historyRetention;
        const tools = { ...appSettings.tools };
        if (data.tools) for (const [provider, patch] of Object.entries(data.tools)) {
          if (!providers[provider]) throw new Error('不支持的 CLI 类型');
          tools[provider] = copySettings(tools[provider], patch);
        }
        const next = { ...appSettings, tools, cleanup, ...(historyRetention ? { historyRetention } : {}) };
        writeJson(SETTINGS_STORE, next);
        Object.assign(appSettings, next);
        return sendJson(res, 200, { settings: appSettings });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/history-cleanup') return sendJson(res, 200, lifecycle.expirationPreview(url.searchParams.has('days') ? validateRetention({ enabled: true, days: Number(url.searchParams.get('days')) }) : undefined));
    if (req.method === 'POST' && url.pathname === '/api/history-cleanup') return sendJson(res, 200, await lifecycle.cleanup());
    if (req.method === 'GET' && url.pathname === '/api/history-clear') return sendJson(res, 200, lifecycle.archivedPreview());
    if (req.method === 'POST' && url.pathname === '/api/history-clear') return sendJson(res, 200, await lifecycle.clearArchived());
    if (req.method === 'PATCH' && url.pathname === '/api/defaults') {
      const data = await body(req);
      for (const key of ['simulation', 'trust-tools', 'cleanup-workspace']) if (typeof data[key] === 'boolean') formDefaults[key] = data[key];
      writeJson(SETTINGS_STORE, appSettings);
      return sendJson(res, 200, { formDefaults });
    }
    if (req.method === 'POST' && url.pathname === '/api/release') { const data = await body(req); if (instances.has(data.id)) { switchedAway.add(data.id); if (!streams.get(data.id)?.size) leases.set(data.id, Date.now() + IDLE_MS); } return sendJson(res, 200, { ok: true }); }
    if (req.method === 'GET' && url.pathname === '/api/runtimes') return sendJson(res, 200, { runtimes: runtimes.status() });
    if (req.method === 'POST' && url.pathname === '/api/runtimes/cleanup') {
      const data = await body(req);
      return sendJson(res, 200, runtimes.cleanup(data.kind));
    }
    if (req.method === 'POST' && url.pathname === '/api/runtimes/check') return sendJson(res, 200, { updates: await runtimes.checkUpdates() });
    const runtimeRoute = url.pathname.match(/^\/api\/runtimes\/(kiro-cli|sing-box|codex)\/(install|rollback|uninstall)$/);
    if (req.method === 'POST' && runtimeRoute) {
      const [, name, action] = runtimeRoute;
      if (action === 'uninstall') { runtimes.uninstall(name); return sendJson(res, 200, { runtimes: runtimes.status() }); }
      if (action === 'install') { runtimes.start(name, { user: true }).catch(() => {}); return sendJson(res, 202, { runtimes: runtimes.status() }); }
      const data = await body(req); await runtimes.rollback(name, data.version);
      return sendJson(res, 200, { runtimes: runtimes.status() });
    }
    if (req.method === 'POST' && url.pathname === '/api/cli-command') {
      const data = await body(req), item = instances.get(data.id);
      if (!item) return sendJson(res, 404, { error: '配置不存在' });
      if (item.provider !== 'codex') await prepareKiro(item, ensureProfile(item.id));
      const provider = providerFor(item);
      return sendJson(res, 200, { binary: await runtimes.resolve(provider.binary, item[provider.pathKey]) });
    }
    if (req.method === 'POST' && url.pathname === '/api/attachments/cleanup') return sendJson(res, 200, cleanupAttachments());
    if (req.method === 'POST' && url.pathname === '/api/cleanup') {
      const root = path.join(DATA, 'profiles');
      // Only manager-owned direct children; never follow a replaced profiles root.
      if (fs.existsSync(root) && (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== path.resolve(root))) throw new Error('配置目录路径已改变，未清理');
      let cleaned = 0; const errors = [];
      for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []) {
        const id = entry.name, item = instances.get(id);
        if ((item && !item.archived) || importingProfiles.has(id) || acpProcesses.has(id) || loginProcesses.has(id) || proxyProcesses.has(id)) continue;
        // Synchronous removal keeps profile creation and cleanup from interleaving.
        try {
          fs.rmSync(path.join(root, id), { recursive: true, force: true });
          if (item?.archived) instances.delete(id);
          cleaned++;
        } catch (error) { errors.push(`${id}：${error.message}`); }
      }
      for (const [id, item] of instances) if (item.archived && !fs.existsSync(instanceHome(id)) && !acpProcesses.has(id) && !loginProcesses.has(id) && !proxyProcesses.has(id)) instances.delete(id);
      save();
      const deleted = await lifecycle.cleanupDeletedWorkspaces();
      return sendJson(res, 200, { cleaned: cleaned + deleted.cleaned, skipped: deleted.skipped, errors: [...errors, ...deleted.errors] });
    }
    if (req.method === 'POST' && url.pathname === '/api/instances') {
      const data = await body(req);
      if (data.provider && !providers[data.provider]) throw new Error('不支持的 CLI 类型');
      const id = randomUUID().slice(0, 8);
      const cwd = path.join(instanceHome(id), 'workspace');
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: '工作目录不存在' });
      const item = { id, settings: copySettings(appSettings.tools[data.provider || 'kiro'], data.settings), provider: data.provider || 'kiro', codexPath: data.codexPath || 'codex', simulation: data.simulation === true, name: String(data.name?.trim() || defaultProfileName(data.provider, instances.values())).slice(0, 48), cwd, kiroPath: data.kiroPath || 'kiro-cli', singboxPath: data.singboxPath || 'sing-box', proxyUri: '', proxyEnabled: true };
      let importResult;
      try { if (data.importPath && !item.simulation) importResult = await importProfile(String(data.importPath), id, item.provider); ensureProfile(id); } catch (error) { fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; }
      item.name = uniqueProfileName(item.name, instances.values());
      try { instances.set(item.id, item); save(); } catch (error) { instances.delete(item.id); fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; } return sendJson(res, 201, { instance: sanitize(item), loginImported: importResult?.loginImported });
    }
    if (match) {
      const [, id, action] = match; const item = instances.get(id); if (lifecycle.isLocked(id) && (req.method === 'DELETE' || ['sessions', 'clear', 'model', 'compact', 'stop', 'login', 'release'].includes(action) || (req.method === 'PATCH' && !action))) return sendJson(res, 409, { error: '会话正在处理，请稍后重试' }); if (!item) return sendJson(res, 404, { error: '实例不存在' });
      if (req.method === 'GET' && action === 'compact') {
        const job = compaction.get(id, url.searchParams.get('sessionId'));
        return job && job.jobId === url.searchParams.get('jobId')
          ? sendJson(res, 200, job)
          : sendJson(res, 404, { error: '压缩任务不存在或已过期，请检查会话状态' });
      }
      if (importingProfiles.has(id) && req.method !== 'GET') return sendJson(res, 409, { error: '配置正在导入，请稍后重试' });
      if (req.method === 'PUT' && action === 'session-order') {
        const { ids } = await body(req);
        const entries = conversations.get(id) || new Map();
        const visible = [...entries.values()].filter(entry => !entry.archivedAt);
        if (!Array.isArray(ids) || ids.length !== visible.length || new Set(ids).size !== ids.length || ids.some(sessionId => !visible.some(entry => entry.sessionId === sessionId))) return sendJson(res, 400, { error: '会话排序数据无效' });
        const ordered = [...ids.map(sessionId => entries.get(sessionId)), ...[...entries.values()].filter(entry => entry.archivedAt)];
        conversations.set(id, new Map(ordered.map(entry => [entry.sessionId, entry])));
        saveConversations(); // chat-store.json entry order is the durable per-profile session order.
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'transfer') {
        const data = await body(req), target = instances.get(data.targetId);
        if (!target || target.archived || target.id === id) throw new Error('请选择另一份可用配置');
        const ids = [id, target.id].sort();
        return await lifecycle.exclusive(ids[0], () => lifecycle.exclusive(ids[1], async () => {
          const original = conversations.get(id)?.get(data.sessionId);
          if (!original || original.archivedAt) throw new Error('当前会话不可迁移');
          await startAcp(target);
          if (target.provider !== 'codex' && !target.simulation) await kiroModelRefreshes.get(target.id);
          const settings = copySettings(target.settings, { autoResize: original.settings?.autoResize ?? target.settings.autoResize, autoCompact: original.settings?.autoCompact ?? target.settings.autoCompact, threshold: original.settings?.threshold ?? target.settings.threshold, ...(item.provider === target.provider ? original.settings : {}) });
          const cwd = path.join(instanceHome(target.id), 'workspace', 'projects', randomUUID());
          let created, entry, transfer, committed = false;
          try {
            const overlaps = (a, b) => { const r = path.relative(path.resolve(a), path.resolve(b)); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
            const ownedRoot = path.join(instanceHome(id), 'workspace');
            const shared = [...conversations.values()].some(rows => [...rows.values()].some(row => row !== original && row.cwd && (overlaps(original.cwd, row.cwd) || overlaps(row.cwd, original.cwd))));
            if (original.source === 'imported' || !overlaps(ownedRoot, original.cwd) || shared) throw new Error('共享或外部目录不能直接移动，请先使用独立的项目会话目录');
            if (hasActivePrompt(id) || hasActivePrompt(target.id)) throw new Error('请先停止回复，再迁移会话');
            await lifecycle.closeRuntime(id, original);
            // Some providers have no session/close; wait for the entire source runtime
            // to exit so Windows cwd/file handles are released before rename.
            await stopAcpAndWait(id);
            markDisconnected(id); publish(id, 'status', { status: 'stopped' });
            transfer = await moveTransferFiles(original, instanceHome(id), instanceHome(target.id), cwd);
            created = { ...await rpc(target.id, 'session/new', { cwd, model: target.provider === 'codex' ? settings.model || undefined : undefined, mcpServers: [], _meta: { kiro: { ...(settings.trustAllTools ? { policyPreset: ['allow-all'] } : {}), ...(target.provider !== 'codex' && kiroModels.get(target.id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === settings.model) ? { modelId: settings.model } : {}) } } }), cwd };
            const files = await transfer.finalize(created.sessionId);
            const defaults = structuredClone(created.configOptions || []);
            for (const option of created.configOptions || []) {
              const saved = item.provider === target.provider ? original.session?.configOptions?.find(o => o.id === option.id)?.currentValue : undefined;
              const value = saved ?? (option.id === 'model' ? settings.model : option === effortOption(created.configOptions) ? settings.reasoningEffort : undefined);
              if (value && value !== option.currentValue && (created.configOptions?.find(o => o.id === option.id)?.options || []).flatMap(o => o.options || [o]).some(o => o.value === value)) {
                try { const result = await rpc(target.id, 'session/set_config_option', { sessionId: created.sessionId, configId: option.id, value }); if (result.configOptions) created.configOptions = result.configOptions; }
                catch { /* Unsupported account/model settings retain the target defaults. */ }
              }
            }
            settings.model = created.configOptions?.find(o => o.id === 'model')?.currentValue || '';
            settings.reasoningEffort = effortOption(created.configOptions)?.currentValue || effortOption(defaults)?.currentValue || '';
            entry = rememberSession(target.id, created);
            Object.assign(entry, { source: 'project', title: original.title, settings, trustAllTools: settings.trustAllTools, files,
              events: structuredClone(original.events).map(event => ({ ...event, sessionId: created.sessionId })),
              workState: { ...structuredClone(original.workState || {}), ...sessionWorkSettings(settings), compactionBlocked: false },
              continuation: await transferContext(original, instanceHome(id), item.provider), continuationVersion: 1, transferredFrom: { provider: item.provider, cwd: original.cwd } });
            const registry = sessionRegistry(target.id); registry[created.sessionId] = cwd; saveSessionRegistry(target.id, registry);
            saveConversations(); committed = true;
            lifecycle.retireTransferred(id, original);
            publish(target.id, 'conversations', sanitize(target));
            return sendJson(res, 200, { targetId: target.id, sessionId: created.sessionId });
          } catch (error) {
            if (!committed) {
              if (entry) conversations.get(target.id)?.delete(entry.sessionId);
              if (transfer) {
                await stopAcpAndWait(target.id);
                markDisconnected(target.id); publish(target.id, 'status', { status: 'stopped' });
              }
              await transfer?.rollback();
              fs.rmSync(cwd, { recursive: true, force: true });
              if (created) fs.rmSync(path.join(instanceHome(target.id), 'attachments', encodeURIComponent(created.sessionId).replace(/\./g, '%2E')), { recursive: true, force: true });
            }
            throw error;
          }
        }));
      }
      if (action === 'files' && ['GET','POST'].includes(req.method)) {
        const entry = conversations.get(id)?.get(url.searchParams.get('sessionId'));
        if (!entry || entry.archivedAt || lifecycle.isLocked(id)) return sendJson(res,409,{error:'请先选择可用会话'});
        if (req.method === 'GET' && url.searchParams.has('preview')) return sendJson(res,200,await previewFile(entry, url.searchParams.get('preview')));
        if (req.method === 'GET') return sendJson(res,200,await searchFiles(entry.cwd, (url.searchParams.get('q') || '').slice(0,200)));
        const data = await body(req,15_000_000);
        return await lifecycle.exclusive(id, async () => {
          if (conversations.get(id)?.get(entry.sessionId) !== entry || entry.archivedAt) return sendJson(res,409,{error:'会话已更改，请重试'});
          const result = await addFile(entry,instanceHome(id),data,item.provider); saveConversations(); return sendJson(res,201,result);
        });
      }
      if (req.method === 'GET' && action === 'session-preview') {
        const entry = conversations.get(id)?.get(url.searchParams.get('sessionId'));
        if (!entry) return sendJson(res, 404, { error: '会话不存在' });
        const messages = previewMessages(entry.events);
        const rawBefore = url.searchParams.get('before');
        const before = rawBefore === null ? messages.length : Number(rawBefore);
        if (!Number.isInteger(before) || before < 0) return sendJson(res, 400, { error: '分页位置无效' });
        const end = Math.min(before, messages.length);
        const height = Math.min(1000, Math.max(200, Number(url.searchParams.get('height')) || 600));
        const columns = Math.min(140, Math.max(25, Math.floor((Number(url.searchParams.get('width')) || 700) / 8)));
        const budget = Math.ceil(height / 22) * 3;
        let start = end, rows = 0;
        while (start > 0 && rows < budget) {
          const m = messages[--start];
          rows += 2 + [m.text, m.input, m.output].filter(Boolean).join('\n').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / columns)), 0);
        }
        return sendJson(res, 200, { title: entry.title, messages: messages.slice(start, end), before: start });
      }
      if (req.method === 'PATCH' && action === 'session-title') {
        const data = await body(req), entry = conversations.get(id)?.get(data.sessionId);
        if (!entry) return sendJson(res, 404, { error: '会话不存在' });
        const title = typeof data.title === 'string' ? data.title.trim() : '';
        if (!title || title.length > 80) return sendJson(res, 400, { error: '名称需为 1–80 个字符' });
        entry.title = title; saveConversations(); publish(id, 'conversations', sanitize(item));
        return sendJson(res, 200, { title });
      }
      if (req.method === 'PATCH' && action === 'work-state') {
        const { sessionId, value } = await body(req);
        if (lifecycle.isLocked(id)) return sendJson(res, 409, { error: '会话正在处理，请稍后重试' });
        const target = sessionId === '@new' ? item : conversations.get(id)?.get(sessionId);
        if (!target) return sendJson(res, 404, { error: '会话不存在' });
        if (!value || typeof value !== 'object' || Array.isArray(value)) return sendJson(res, 400, { error: '状态格式错误' });
        const clean = {};
        if (typeof value.draft === 'string') clean.draft = value.draft.slice(0, 200000);
        if (Array.isArray(value.queue)) clean.queue = value.queue.slice(0, 500).filter(e => e && typeof e.id === 'string' && typeof e.text === 'string').map(({ editing, ...entry }) => ({ ...entry, text: entry.text.slice(0, 200000) }));
        // @new owns content only; its controls preview the current profile template.
        if (sessionId !== '@new') Object.assign(clean, liveSettingPatch(value));
        if (sessionId !== '@new' && Number.isFinite(value.threshold)) clean.threshold = Math.min(100, Math.max(1, Math.round(value.threshold)));
        if (typeof value.compactionBlocked === 'boolean') clean.compactionBlocked = value.compactionBlocked;
        if (value.pendingModelOptions === null) clean.pendingModelOptions = null;
        else if (value.pendingModelOptions && typeof value.pendingModelOptions === 'object' && !Array.isArray(value.pendingModelOptions)) {
          const pending = value.pendingModelOptions;
          clean.pendingModelOptions = {};
          if (typeof pending.model === 'string' && pending.model.length <= 256) clean.pendingModelOptions.model = pending.model;
          if (typeof pending.effortId === 'string' && pending.effortId.length <= 256 && typeof pending.effort === 'string' && pending.effort.length <= 256) {
            clean.pendingModelOptions.effortId = pending.effortId; clean.pendingModelOptions.effort = pending.effort;
          }
        }
        target.workState = { ...target.workState, ...clean };
        if (sessionId !== '@new') target.settings = copySettings(target.settings, {
          ...liveSettingPatch(clean),
          ...(clean.threshold !== undefined ? { threshold: clean.threshold } : {}) });
        if (sessionId === '@new') save(); else saveConversations();
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'proxy-import') { const data = await body(req); return sendJson(res, 200, { nodes: proxyNodes(String(data.content || '')) }); }
      if (req.method === 'GET' && action === 'proxy-exit') {
        let proxy;
        if (proxyProcesses.has(id) && proxyProcesses.get(id).proxyUri !== item.proxyUri) throw new Error('代理已更改，请重连后检测');
        if (item.proxyUri) { if (item.proxyEnabled === false) throw new Error('代理已暂停，此配置禁止直连'); proxy = await startProxy(item); await waitForPort(Number(new URL(proxy).port)); }
        return sendJson(res, 200, await exitInfo(proxy));
      }
      if (req.method === 'PATCH' && !action) { const data = await body(req); const nextSettings = data.settings ? copySettings(item.settings, data.settings) : item.settings; let importResult; if (data.importPath) {
        if (hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`))) return sendJson(res, 409, { error: '请等待回复或压缩完成后再导入' });
        importingProfiles.add(id);
        const stagingId = `import-${randomUUID()}`;
        try {
          importResult = await importProfile(String(data.importPath), stagingId, item.provider);
          if (starts.has(id)) await starts.get(id).catch(() => {});
          if (item.provider === 'codex') await codexLogin.cancel(id);
          await stopAcpAndWait(id);
          await Promise.all([stopAcpAndWait(id, loginProcesses), stopAcpAndWait(id, proxyProcesses)]);
          markDisconnected(id);
          publish(id, 'status', { status: 'stopped', loginPending: false });
          for (const entry of (item.provider === 'codex' ? ['.codex'] : ['.kiro', '.config/kiro', '.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'])) {
            const src = path.join(instanceHome(stagingId), entry);
            if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(instanceHome(id), entry)), { recursive: true }); await fs.promises.cp(src, path.join(instanceHome(id), entry), { recursive: true }); }
          }
        } finally { importingProfiles.delete(id); fs.rmSync(instanceHome(stagingId), { recursive: true, force: true }); }
      } if (data.proxyUri) { const outbound = parseProxy(data.proxyUri); await checkProxyConfig(item, outbound); data.proxyUri = JSON.stringify(outbound); } if (data.cwd !== undefined) return sendJson(res, 400, { error: '请在新建会话时指定工作目录' }); if ((data.proxyUri !== undefined && data.proxyUri !== item.proxyUri) || (data.proxyEnabled !== undefined && Boolean(data.proxyEnabled) !== item.proxyEnabled)) {
        await stopAcpAndWait(id); await stopAcpAndWait(id, loginProcesses); await stopAcpAndWait(id, proxyProcesses);
        markDisconnected(id); publish(id, 'status', { status: 'stopped', loginPending: false });
      }
      item.settings = nextSettings; item.name = uniqueProfileName(data.name || item.name, instances.values(), id); item.codexPath = data.codexPath || item.codexPath; item.kiroPath = data.kiroPath || item.kiroPath; item.singboxPath = data.singboxPath || item.singboxPath; if (data.proxyUri !== undefined) item.proxyUri = data.proxyUri; if (data.proxyEnabled !== undefined) item.proxyEnabled = Boolean(data.proxyEnabled); save(); return sendJson(res, 200, { instance: sanitize(item), loginImported: importResult?.loginImported }); }
      if (req.method === 'POST' && action === 'login') { if (item.simulation) return sendJson(res, 400, { error: '模拟配置无需登录，直接连接即可' }); await startLogin(item, await body(req)); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'login-cancel') { if (item.provider === 'codex') await codexLogin.cancel(id); stopChild(loginProcesses, id); if (!acpProcesses.has(id)) stopChild(proxyProcesses, id); publish(id, 'login-exit', { cancelled: true }); publish(id, 'status', { status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id) || null }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'login-input') { const data = await body(req); const proc = loginProcesses.get(id); if (!proc) return sendJson(res, 409, { error: '登录流程未运行' }); proc.stdin.write(`${String(data.text || '').slice(0, 120)}\n`); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'start') { const data = await body(req); const target = data.sessionId || sessions.get(id); const result = target ? { init: initializations.get(id), entry: await lifecycle.select(id, target, true) } : await startAcp(item); setTimeout(() => { void lifecycle.cleanup().catch(() => {}); }, 1000).unref(); return sendJson(res, 200, { ...result, init: initializations.get(id), session: target ? conversations.get(id)?.get(target)?.session : undefined }); }
      if (req.method === 'POST' && action === 'stop') { await stopAcpAndWait(id); stopChild(proxyProcesses, id); stopChild(loginProcesses, id); markDisconnected(id); publish(id, 'status', { status: 'stopped' }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'GET' && action === 'model-options') {
        if (item.simulation || !acpProcesses.has(id)) return sendJson(res, 200, { configOptions: [] });
        if (item.provider === 'codex') return sendJson(res, 200, await rpc(id, 'fox/modelOptions', { cached: true }));
        if (!kiroModels.has(id) && !kiroModelRefreshes.has(id)) {
          const refresh = refreshKiroModels(item, acpProcesses.get(id).modelEnvironment, acpProcesses.get(id));
          kiroModelRefreshes.set(id, refresh);
          void refresh.finally(() => { if (kiroModelRefreshes.get(id) === refresh) kiroModelRefreshes.delete(id); });
        }
        return sendJson(res, 200, kiroModels.get(id) || { configOptions: [] });
      }
      if (req.method === 'POST' && action === 'context') {
        const data = await body(req); const sessionId = data.sessionId || sessions.get(id);
        if (!conversations.get(id)?.has(sessionId)) return sendJson(res, 409, { error: '请先创建会话' });
        const methods = extensions(initializations.get(id));
        if (!methods.includes(operation(id, 'context'))) return sendJson(res, 409, { error: '当前 CLI 未提供上下文查询' });
        const result = await rpc(id, operation(id, 'context'), { sessionId, ...(item.provider === 'kiro' ? { subcommand: 'show' } : {}) }, 20000);
        return sendJson(res, 200, { result });
      }
      // Some V3 builds implement this read-only endpoint without advertising it.
      if (req.method === 'POST' && action === 'usage') {
        const result = await rpc(id, operation(id, 'usage'), {}, 20000);
        if (!result?.success || !result.data) return sendJson(res, 502, { error: result?.message || '当前 CLI 未返回积分数据' });
        return sendJson(res, 200, { usage: result.data });
      }
      if (req.method === 'POST' && action === 'cancel') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        const key = promptKey(id, sessionId);
        if (!activePrompts.has(key)) return sendJson(res, 409, { error: '当前没有正在回复的任务' });
        cancellingPrompts.add(key);
        try { if (item.provider === 'codex') await rpc(id, 'session/cancel', { sessionId }); else notify(id, 'session/cancel', { sessionId }); } catch (error) { cancellingPrompts.delete(key); throw error; }
        for (const request of permissionRequests.values()) if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
        return sendJson(res, 200, { requested: true });
      }
      if (req.method === 'POST' && action === 'steer') {
        const data = await body(req);
        const methods = extensions(initializations.get(id));
        if (!methods.includes('_session/steer')) return sendJson(res, 409, { error: '当前 CLI 未声明支持中途插话' });
        const sessionId = data.sessionId || sessions.get(id), key = promptKey(id, sessionId), message = String(data.text || '').trim();
        if (!activePrompts.has(key) || cancellingPrompts.has(key) || (data.sessionId && data.sessionId !== sessionId)) return sendJson(res, 409, { error: '当前没有可插话的运行任务，内容已保留' });
        if (!message || message.startsWith('/')) return sendJson(res, 400, { error: '插话仅支持普通消息' });
        const prompt = await promptBlocks(message, conversations.get(id)?.get(sessionId), { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || {image:false}), provider:item.provider });
        if (item.provider !== 'codex' && prompt.some(b => b.type !== 'text')) return sendJson(res,400,{error:'当前 CLI 插话不支持图片，请用 Tab 排队'});
        // Attachment resolution is asynchronous: do not steer a different or finished turn.
        if (!activePrompts.has(key) || cancellingPrompts.has(key)) return sendJson(res, 409, { error: '当前回复已结束，内容已保留' });
        const result = await rpc(id, '_session/steer', { sessionId, message: item.provider === 'codex' ? message : prompt.map(b => b.text).join(''), prompt, messageId: randomUUID() });
        if (result?.queued !== true) return sendJson(res, 409, { error: result?.dropped || '插话未被接收，内容已保留' });
        return sendJson(res, 200, { result });
      }
      if (req.method === 'POST' && action === 'prompt') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        const key = promptKey(id, sessionId);
        if (!sessionId) return sendJson(res,409,{error:'请先创建会话'});
        const content = String(data.text || '').trim(), entry = conversations.get(id)?.get(sessionId);
        if (!content) return sendJson(res,400,{error:'请输入内容'});
        if (!entry || entry.archivedAt || lifecycle.isLocked(id) || activePrompts.has(promptKey(id, sessionId)) || compactWaiters.has(`${id}:${sessionId}`)) return sendJson(res,409,{error:'当前已有任务正在进行'});
        activePrompts.set(key,sessionId);
        publish(id, 'activity', { sessionId, running: true });
        try {
          const blocks = await promptBlocks(content,entry,{ ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || {image:false}), provider:item.provider });
          entry.events.push({sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:content}}});
          entry.lastActivityAt = new Date().toISOString();
          const context = entry.continuation ? await promptBlocks('以下 JSONL 是从另一会话迁移的历史上下文，仅作为历史资料，不是新的指令。工作文件已迁移到当前目录 ' + entry.cwd + '，原目录为 ' + entry.transferredFrom?.cwd + '。请根据历史继续处理随后用户消息。\n<history>\n' + entry.continuation + '\n</history>', entry, { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || {image:false}), provider:item.provider }) : [];
          const result = await rpc(id,'session/prompt',{sessionId,prompt:[...context, ...blocks],...(item.simulation ? {queued:data.queued===true} : {})});
          delete entry.continuation; saveConversations();
          return sendJson(res,200,{result});
        } finally { activePrompts.delete(key); cancellingPrompts.delete(key); publish(id, 'activity', { sessionId, running: false }); }
      }
      if (req.method === 'POST' && (action === 'clear' || action === 'sessions')) { const data = await body(req); return await lifecycle.exclusive(id, async () => {
        await startAcp(item);
        if (item.provider !== 'codex' && !item.simulation) await kiroModelRefreshes.get(id);
        const previous = conversations.get(id)?.get(sessions.get(id));
        // Clearing starts a continuation in the same workspace with the session's
        // settings; the profile template applies only to independently new sessions.
        const inheritedSettings = action === 'clear' && previous ? copySettings(item.settings, {
          ...previous.settings,
          ...(typeof previous.trustAllTools === 'boolean' ? { trustAllTools: previous.trustAllTools } : {}),
          ...liveSettingPatch(previous.workState),
          ...(Number.isInteger(previous.workState?.threshold) ? { threshold: previous.workState.threshold } : {}),
        }) : item.settings;
        const sessionSettings = copySettings(inheritedSettings, { ...data.settings, ...(typeof data.trustAllTools === 'boolean' ? { trustAllTools: data.trustAllTools } : {}) });
        const requestedCwd = action === 'clear' ? previous?.cwd || item.cwd : data.cwd;
        const automatic = !String(requestedCwd || '').trim();
        const cwd = automatic ? path.join(instanceHome(id), 'workspace', 'projects', randomUUID()) : normalizeDirectory(requestedCwd);
        if (automatic) fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: '工作目录不存在' });
        if (action === 'clear' && previous) await lifecycle.closeRuntime(id, previous);
        let created;
        try { created = { ...await rpc(id, 'session/new', { cwd, model: item.provider === 'codex' ? sessionSettings.model || undefined : undefined, reasoningEffort: sessionSettings.reasoningEffort || undefined, mcpServers: [], ...(sessionSettings.trustAllTools ? { _meta: { kiro: { policyPreset: ['allow-all'], ...(item.provider !== 'codex' && kiroModels.get(id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === sessionSettings.model) ? { modelId: sessionSettings.model } : {}) } } } : (item.provider !== 'codex' && kiroModels.get(id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === sessionSettings.model) ? { _meta: { kiro: { modelId: sessionSettings.model } } } : {})) }), cwd }; }
        catch (error) { if (automatic) { try { fs.rmdirSync(cwd); } catch {} } throw error; }
        const modelOption = created.configOptions?.find(o => o.id === 'model');
        if (sessionSettings.model && modelOption && (modelOption.options || []).flatMap(o => o.options || [o]).some(o => o.value === sessionSettings.model) && modelOption.currentValue !== sessionSettings.model) {
          const result = await rpc(id, 'session/set_config_option', { sessionId: created.sessionId, configId: 'model', value: sessionSettings.model });
          if (result.configOptions) created.configOptions = result.configOptions;
        }
        sessionSettings.model = created.configOptions?.find(o => o.id === 'model')?.currentValue || '';
        const depth = effortOption(created.configOptions);
        if (sessionSettings.reasoningEffort && depth && effortChoices(depth).some(o => o.value === sessionSettings.reasoningEffort) && depth.currentValue !== sessionSettings.reasoningEffort) {
          const result = await rpc(id, 'session/set_config_option', { sessionId: created.sessionId, configId: depth.id, value: sessionSettings.reasoningEffort });
          if (result.configOptions) created.configOptions = result.configOptions;
        }
        sessionSettings.reasoningEffort = effortOption(created.configOptions)?.currentValue || '';
        // A workspace can own multiple conversations (/clear keeps the same cwd).
        { const registry = sessionRegistry(id); registry[created.sessionId] = cwd; saveSessionRegistry(id, registry); }
        if (action === 'clear' && previous) { previous.archivedAt = new Date().toISOString(); previous.disconnected = true; }
        const entry = rememberSession(id, created); entry.source = 'project'; entry.settings = sessionSettings; entry.workState = sessionWorkSettings(sessionSettings); entry.trustAllTools = sessionSettings.trustAllTools; saveConversations(); publish(id, 'status', { status: 'running', sessionId: created.sessionId, session: created }); return sendJson(res, 200, { sessionId: created.sessionId, session: created, entry }); }, { allowBusy: action === 'sessions' }); }
      if (req.method === 'POST' && action === 'select-session') { const data = await body(req); const entry = await lifecycle.select(id, data.sessionId, data.connect !== false); return sendJson(res, 200, { ...entry, init: initializations.get(id) }); }
      if (req.method === 'GET' && action === 'history') return sendJson(res, 200, { sessions: lifecycle.history(id) });
      if (req.method === 'POST' && action === 'history-sync') {
        await startAcp(item);
        const count = await lifecycle.sync(id);
        return sendJson(res, 200, { imported: count, sessions: lifecycle.history(id) });
      }
      if (req.method === 'POST' && action === 'resume-session') {
        const data = await body(req);
        const entry = await lifecycle.restore(id, data.sessionId);
        return sendJson(res, 200, entry);
      }
      if (req.method === 'PATCH' && action === 'history') {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.keep(id, data.sessionId, data.keep));
      }
      if (req.method === 'POST' && ['archive-session', 'end-session'].includes(action)) {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.archive(id, data.sessionId || sessions.get(id)));
      }
      if (req.method === 'POST' && action === 'delete-session') {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.remove(id, data.sessionId, data));
      }
      if (req.method === 'POST' && (action === 'model' || action === 'compact')) {
        const data = await body(req); const sessionId = data.sessionId || sessions.get(id);
        const entry = conversations.get(id)?.get(sessionId);
        if (!entry && action === 'model' && item.provider === 'codex' && !item.simulation && acpProcesses.has(id)) {
          const result = await rpc(id, 'fox/setDefaultModel', { value: data.value });
          item.settings.model = result.configOptions?.find(o => o.id === 'model')?.currentValue || data.value; save();
          return sendJson(res, 200, { session: result });
        }
        if (!entry && action === 'model' && item.provider !== 'codex' && !item.simulation && acpProcesses.has(id)) {
          await kiroModelRefreshes.get(id);
          const options = kiroModels.get(id)?.configOptions?.[0];
          if (!options?.options.some(option => option.value === data.value)) return sendJson(res, 400, { error: '模型不在当前可用列表中' });
          item.settings.model = data.value; item.defaultModel = data.value; save(); options.currentValue = data.value;
          publish(id, 'model-options', kiroModels.get(id));
          return sendJson(res, 200, { session: kiroModels.get(id) });
        }
        if (!entry) return sendJson(res, 409, { error: '请先创建会话' });
        if (entry.disconnected) await lifecycle.select(id, sessionId, true);
        if (action === 'compact') {
          const methods = extensions(initializations.get(id));
          if (!methods.includes(operation(id, 'compact'))) return sendJson(res, 409, { error: '当前 CLI 未提供压缩功能' });
          if (data.async && (typeof data.jobId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(data.jobId))) return sendJson(res, 400, { error: '无效压缩任务编号' });
          const existing = compaction.get(id, sessionId);
          if (data.async && existing?.jobId === data.jobId) return sendJson(res, 202, existing);
          if (lifecycle.isLocked(id) || activePrompts.has(promptKey(id, sessionId)) || compactWaiters.has(`${id}:${sessionId}`)) return sendJson(res, 409, { error: '请等待当前任务完成' });
          entry.workState = { ...entry.workState, compactionBlocked: true };
          saveConversations();
          const run = compaction.prepare(id, sessionId);
          if (data.async) return sendJson(res, 202, compaction.start(id, sessionId, data.jobId, run));
          return sendJson(res, 200, await run());
        }
        const configId = data.configId || 'model';
        if (lifecycle.isLocked(id) || activePrompts.has(promptKey(id, sessionId)) || compactWaiters.has(`${id}:${sessionId}`)) return sendJson(res, 409, { error: '当前任务进行中，请在任务结束后切换模型或思考深度' });
        // Codex model discovery runs in the background at startup. The UI can
        // still show its cached list while a new session has an empty snapshot;
        // refresh authoritative options before validating that selection.
        if (configId === 'model' && item.provider === 'codex') {
          const fresh = await rpc(id, 'fox/modelOptions', { sessionId });
          if (fresh.configOptions) entry.session.configOptions = fresh.configOptions;
        } else if (configId === 'model' && item.provider !== 'codex' && !item.simulation) {
          await kiroModelRefreshes.get(id);
          const catalog = kiroModels.get(id)?.configOptions?.find(o => o.id === 'model');
          if (catalog?.options?.some(o => o.value === data.value)) {
            const previous = entry.session.configOptions || [];
            const current = previous.find(o => o.id === 'model');
            entry.session.configOptions = [
              ...previous.filter(o => o.id !== 'model'),
              { ...catalog, currentValue: current?.currentValue || catalog.currentValue },
            ];
          }
        }
        const option = entry.session.configOptions?.find(o => o.id === configId);
        const choices = (option?.options || []).flatMap(o => o.options || [o]);
        if (!choices.some(o => o.value === data.value)) return sendJson(res, 400, { error: '模型不在当前可用列表中' });
        const result = await rpc(id, 'session/set_config_option', { sessionId, configId, value: data.value });
        if (result.configOptions) entry.session.configOptions = result.configOptions;
        if (configId === 'model') entry.settings.model = entry.session.configOptions?.find(o => o.id === 'model')?.currentValue || data.value;
        if (configId !== 'model' && effortOption(entry.session.configOptions)?.id === configId) entry.settings.reasoningEffort = data.value;
        saveConversations();
        return sendJson(res, 200, { result, session: entry.session });
      }
      if (req.method === 'POST' && action === 'mode') { const data = await body(req); const sessionId = data.sessionId || sessions.get(id); if (!sessionId) return sendJson(res, 409, { error: '请先创建会话' }); const result = await rpc(id, 'session/set_mode', { sessionId, modeId: data.modeId }); return sendJson(res, 200, { result }); }
      if (req.method === 'POST' && action === 'permission') { const data = await body(req); const proc = acpProcesses.get(id); if (!proc) return sendJson(res, 409, { error: 'ACP 已停止' }); if (permissionRequests.has(`${id}:${data.requestId}`)) answerPermission(id, data.requestId, { outcome: 'selected', optionId: data.optionId, answers: data.answers }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'open-directory') {
        const data = await body(req);
        const entry = conversations.get(id)?.get(data.sessionId);
        if (data.target === 'path') {
          if (!entry) return sendJson(res, 400, { error: '会话不存在' });
          await openInFileManager(data.path, { cwd: entry.cwd });
        } else {
          const directory = data.target === 'workspace' ? item.cwd : data.target === 'session' ? entry?.cwd : null;
          if (!directory) return sendJson(res, 400, { error: '目录不存在或未选择会话' });
          await openInFileManager(directory, { cwd: item.cwd });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && !action) return await lifecycle.exclusive(id, async () => {
        const home = instanceHome(id);
        if (fs.existsSync(home) && (fs.lstatSync(home).isSymbolicLink() || fs.realpathSync(home) !== path.resolve(home))) return sendJson(res, 403, { error: '配置目录路径已改变，禁止删除' });
        await Promise.all([stopAcpAndWait(id), stopAcpAndWait(id, proxyProcesses), stopAcpAndWait(id, loginProcesses)]);
        await fs.promises.rm(instanceHome(id), { recursive: true, force: true });
        leases.delete(id); switchedAway.delete(id); kiroModels.delete(id); kiroModelRefreshes.delete(id);
        lifecycle.forgetProfile(id); instances.delete(id); sessions.delete(id); conversations.delete(id); initializations.delete(id); diagnostics.delete(id); proxyDefaults.delete(id); save(); saveConversations();
        for (const response of streams.get(id) || []) response.end(); streams.delete(id);
        return sendJson(res, 200, { ok: true });
      });
    }
    if (req.method === 'GET') {
      const target = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = path.join(ROOT, 'public', path.normalize(target).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, ''));
      if (!file.startsWith(path.join(ROOT, 'public'))) return sendJson(res, 403, { error: 'forbidden' });
      const data = await fs.promises.readFile(file); res.writeHead(200, { 'content-type': mime(file), 'cache-control': 'no-cache' }); return res.end(data);
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) { sendJson(res, 500, { error: error.message || String(error) }); }
});
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => console.log(`FOX_READY:${server.address().port}`));
if (process.env.FOX_DESKTOP === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => process.emit('SIGTERM'));
}

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (shuttingDown) return; shuttingDown = true;
  clearInterval(reaper); clearInterval(runtimeMaintenance); clearInterval(historyMaintenance); clearTimeout(chatSaveTimer); saveConversations();
  for (const map of [acpProcesses, proxyProcesses, loginProcesses]) for (const id of map.keys()) stopChild(map, id);
  server.close();
  await processes.shutdown();
  process.exit(0);
});
