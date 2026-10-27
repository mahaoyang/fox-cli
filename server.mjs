import { createCodexAdapter } from './server/providers/codex.mjs';
import { createCodexLogin } from './server/providers/codex-login.mjs';
import { providerFor, providers, extensions } from './public/modules/providers.js';
import { lockStore } from './server/lock.mjs';
import { normalizeDirectory } from './shared/paths.mjs';
import { readJson, writeJson } from './server/storage.mjs';
import { uniqueProfileName } from './public/modules/names.js';
import { createLoginManager } from './server/login.mjs';
import { sendJson, body, mime } from './server/http.mjs';
import { createProfileStore } from './server/profiles.mjs';
import { parseProxy, waitForPort } from './server/proxy.mjs';
import { createAcpTransport } from './server/acp.mjs';
import http from 'node:http';
import { createSimulation } from './simulation.mjs';
import { proxyNodes, exitInfo } from './proxy-tools.mjs';
import { RuntimeManager } from './runtimes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn as systemSpawn } from 'node:child_process';
import { createProcessManager } from './server/processes.mjs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.FOX_DATA_DIR || path.join(os.homedir(), '.fox-cli-manager');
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
const pending = new Map();
const activePrompts = new Map();
const compactWaiters = new Map();
const permissionRequests = new Map();
const cancellingPrompts = new Set();
const sessions = new Map();
const conversations = new Map(); // Temporary sessions, grouped by durable Kiro profile.
const diagnostics = new Map();
const initializations = new Map();
const proxyDefaults = new Map();
const importingProfiles = new Set();
const { instanceHome, ensureProfile, importProfile, sessionRegistry, saveSessionRegistry, managedWorkspace, cleanupWorkspace } = createProfileStore(DATA, importingProfiles);
const { rpc, notify, answerPermission, handleAcpLine, rejectPending } = createAcpTransport({ acpProcesses, pending, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish });

const { startLogin: startKiroLogin } = createLoginManager({ loginProcesses, acpProcesses, sessions, instanceHome, prepareKiro, applyProxy, runtimes, publish, spawn });

const codexLogin = createCodexLogin({ spawn, runtimes, ensureProfile, instanceHome, applyProxy, loginProcesses, importingProfiles, publish, stopAcpAndWait, connected: id => acpProcesses.has(id) });
const startLogin = (item, options) => item.provider === 'codex' ? codexLogin.start(item) : startKiroLogin(item, options);
function operation(id, name) {
  return instances.get(id)?.provider === 'codex' ? ({ compact: 'session/compact', context: 'session/context', usage: 'account/usage' }[name]) : ({ compact: '_kiro/session/compact', context: '_kiro/session/context', usage: '_kiro/account/getUsage' }[name]);
}

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try { for (const item of JSON.parse(fs.readFileSync(STORE, 'utf8'))) instances.set(item.id, item); } catch {}
const DEFAULTS_STORE = path.join(DATA, 'defaults.json');
const formDefaults = readJson(DEFAULTS_STORE, {});
const CHAT_STORE = path.join(DATA, 'sessions.json');
try {
  for (const [id, entries, active] of JSON.parse(fs.readFileSync(CHAT_STORE, 'utf8'))) {
    if (!instances.has(id)) continue;
    conversations.set(id, new Map(entries.map(entry => [entry.sessionId, { ...entry, disconnected: true }])));
    if (active) sessions.set(id, active);
  }
} catch {}
function saveConversations() {
  writeJson(CHAT_STORE, [...conversations].filter(([id]) => instances.has(id)).map(([id, entries]) => [id, [...entries.values()], sessions.get(id)]));
}
let chatSaveTimer;


function save() { writeJson(STORE, [...instances.values()]); }
function publish(id, event, data) {
  if (['acp-update', 'conversations', 'status'].includes(event) && !chatSaveTimer) { chatSaveTimer = setTimeout(() => { chatSaveTimer = null; saveConversations(); }, 200); chatSaveTimer.unref(); }
  const packet = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const response of streams.get(id) || []) response.write(packet);
}
function sanitize(item) {
  return { ...item, provider: providerFor(item).id, resolvedCliPath: item.provider === 'codex' ? (item.codexPath !== 'codex' ? item.codexPath : runtimes.records.codex?.current ? runtimes.binary('codex') : null) : null, platform: process.platform, resolvedKiroPath: item.kiroPath && item.kiroPath !== 'kiro-cli' ? item.kiroPath : (runtimes.records['kiro-cli']?.current ? runtimes.binary('kiro-cli') : null), home: instanceHome(item.id), proxyUri: '', proxyConfigured: Boolean(item.proxyUri), proxyType: item.proxyUri?.includes('"hysteria2"') || item.proxyUri?.startsWith('hy2:') || item.proxyUri?.startsWith('hysteria2:') ? 'Hysteria2' : item.proxyUri ? 'Shadowsocks' : '',
    loginPending: loginProcesses.has(item.id), status: acpProcesses.has(item.id) ? 'running' : loginProcesses.has(item.id) ? 'login' : 'stopped',
    sessionId: sessions.get(item.id) || null, conversations: [...(conversations.get(item.id)?.values() || [])].map(({ events, ...entry }) => ({ ...entry, canCleanWorkspace: managedWorkspace(item.id, entry.cwd) })) };
}
async function checkProxyConfig(item, outbound) {
  const directory = fs.mkdtempSync(path.join(DATA, '.proxy-check-'));
  const file = path.join(directory, 'config.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ outbounds: [outbound], route: { final: 'proxy-out' } }), { mode: 0o600 });
    const binary = await runtimes.resolve('sing-box', item.singboxPath);
    await new Promise((resolve, reject) => {
      const child = spawn(binary, ['check', '-c', file], { stdio: ['ignore','ignore','pipe'], env: ensureProfile(item.id) });
      let error = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('代理配置校验超时，原配置已保留')); }, 15000);
      child.stderr.on('data', data => { error = (error + data).slice(-2000); });
      child.once('error', e => { clearTimeout(timer); reject(new Error('无法校验代理：' + e.message)); });
      child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('sing-box 配置校验失败：' + error.replaceAll(outbound.password, '***'))); });
    });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
async function startProxy(item) {
  if (!item.proxyUri) throw new Error('请先配置代理 URI');
  if (proxyProcesses.has(item.id)) return proxyDefaults.get(item.id);
  const outbound = parseProxy(item.proxyUri);
  const listen_port = 20000 + (parseInt(item.id.slice(-4), 16) % 10000);
  const config = { log: { level: 'warn' }, inbounds: [{ type: 'mixed', tag: 'local-in', listen: '127.0.0.1', listen_port }],
    outbounds: [outbound, { type: 'direct', tag: 'direct' }], route: { final: 'proxy-out' } };
  const configPath = path.join(DATA, 'profiles', item.id, 'sing-box.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const p = spawn(await runtimes.resolve('sing-box', item.singboxPath), ['run', '-c', configPath], { stdio: ['ignore', 'ignore', 'pipe'], env: ensureProfile(item.id) });
  p.on('error', error => publish(item.id, 'log', { text: `无法启动 sing-box：${error.message}` }));
  p.stderr.on('data', chunk => { const note = chunk.toString().trim(); if (note) publish(item.id, 'log', { text: `sing-box: ${note}` }); });
  p.on('exit', code => { if (proxyProcesses.get(item.id) !== p) return; proxyProcesses.delete(item.id); proxyDefaults.delete(item.id); publish(item.id, 'proxy', { running: false, code }); });
  p.once('error', () => { if (proxyProcesses.get(item.id) === p) { proxyProcesses.delete(item.id); proxyDefaults.delete(item.id); } });
  p.proxyUri = item.proxyUri;
  proxyProcesses.set(item.id, p);
  proxyDefaults.set(item.id, `http://127.0.0.1:${listen_port}`);
  return `http://127.0.0.1:${listen_port}`;
}
function stopChild(map, id) { if (map === acpProcesses) rejectPending(id, new Error('Kiro ACP 已断开')); const child = map.get(id); if (child) { child.kill('SIGTERM'); map.delete(id); } }
async function prepareKiro(item, env) {
  const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
  if (item.kiroPath && item.kiroPath !== 'kiro-cli') return;
  env.PATH = path.dirname(binary) + path.delimiter + (process.env.PATH || '');
  await new Promise((resolve, reject) => {
    const child = spawn(binary, ['settings', 'app.disableAutoupdates', 'true'], { env, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('关闭 Kiro 自动更新超时')); }, 15000);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('无法关闭 Kiro 自动更新')); });
  });
}
async function applyProxy(item, env) {
  if (item.proxyUri && item.proxyEnabled !== false) {
    const proxy = await startProxy(item);
    await waitForPort(Number(new URL(proxy).port));
    env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = proxy;
    env.http_proxy = env.https_proxy = env.all_proxy = proxy;
  }
}
const starts = new Map();
async function startAcp(item) {
  if (starts.has(item.id)) return starts.get(item.id);
  const task = startAcpOnce(item); starts.set(item.id, task);
  try { return await task; } finally { starts.delete(item.id); }
}
async function startAcpOnce(item) {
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
  if (item.provider !== 'codex') await prepareKiro(item, env);
  await applyProxy(item, env);
  if (item.provider === 'codex') return startCodex(item, env);
  const p = spawn(await runtimes.resolve('kiro-cli', item.kiroPath), ['acp', '--agent-engine=v3'], { cwd: item.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  p.on('error', error => {
    acpProcesses.delete(item.id);
    for (const [key, request] of pending) if (request.instanceId === item.id) { pending.delete(key); request.reject(error); }
    publish(item.id, 'log', { text: `无法启动 Kiro CLI：${error.message}` });
  });
  let buffer = '';
  p.stdout.on('data', chunk => { buffer += chunk.toString(); let i; while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); handleAcpLine(item.id, line); } });
  p.stderr.on('data', chunk => { const text = chunk.toString().trim(); if (text) { diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); } });
  p.on('exit', code => { if (acpProcesses.get(item.id) !== p) return; rejectPending(item.id, new Error(`Kiro ACP 已退出 (${code})：${diagnostics.get(item.id) || ''}`)); acpProcesses.delete(item.id); markDisconnected(item.id); publish(item.id, 'status', { status: 'stopped', code }); });
  acpProcesses.set(item.id, p);
  try {
    const init = await rpc(item.id, 'initialize', { protocolVersion: 1, clientInfo: { name: 'Fox CLI Manager', version: '0.1.0' }, clientCapabilities: { _meta: { kiro: { openExternalUrl: true } } } });
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
async function startCodex(item, env) {
  const child = spawn(await runtimes.resolve('codex', item.codexPath), ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"'], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
  child.stderr.on('data', chunk => { const text = chunk.toString().trim(); diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
  const adapter = createCodexAdapter(child, {
    emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    initialSessions: [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session),
    trustSession: sid => conversations.get(item.id)?.get(sid)?.trustAllTools === true,
    permission: packet => { permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId }); publish(item.id, 'permission', packet); },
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
  const entry = { sessionId: created.sessionId, title: `会话 ${conversations.get(id).size + 1}`, cwd: created.cwd, createdAt: new Date().toISOString(), session: created, events: [] };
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
  const previousEvents = entry.events;
  entry.events = [];
  try {
    entry.session = { ...await rpc(id, 'session/load', { sessionId: entry.sessionId, nativeSessionId: entry.session?.nativeSessionId, model: entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue, allowEmpty: entry.events.length === 0 && previousEvents.length === 0, cwd: entry.cwd, mcpServers: [], ...(entry.trustAllTools === true ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}) }), sessionId: entry.sessionId, cwd: entry.cwd };
    if (!entry.events.length) entry.events = previousEvents;
    delete entry.disconnected;
  } catch (error) { entry.events = previousEvents; throw error; }
}
async function stopAcpAndWait(id, map = acpProcesses) {
  const child = map.get(id);
  if (!child) return;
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
const leases = new Map();
const switchedAway = new Set();
const IDLE_MS = Number(process.env.FOX_IDLE_MS || 60000);
const GRACE_MS = Number(process.env.FOX_GRACE_MS || 30000);
async function releaseProfile(id) {
  if (starts.has(id)) await starts.get(id).catch(() => {});
  if (streams.get(id)?.size || activePrompts.has(id)) return;
  await stopAcpAndWait(id);
  stopChild(proxyProcesses, id); stopChild(loginProcesses, id);
  markDisconnected(id); publish(id, 'status', { status: 'stopped' });
}
const reaper = setInterval(() => {
  for (const id of instances.keys()) {
    if (streams.get(id)?.size) { leases.delete(id); continue; }
    if (activePrompts.has(id) || [...compactWaiters.keys()].some(key => key.startsWith(id + ':'))) { leases.set(id, Date.now() + IDLE_MS); continue; }
    if (!leases.has(id)) leases.set(id, Date.now() + GRACE_MS);
    if (Date.now() < leases.get(id)) continue;
    leases.delete(id);
    if (acpProcesses.has(id) || proxyProcesses.has(id) || loginProcesses.has(id)) void releaseProfile(id).catch(error => publish(id, 'log', { text: error.message }));
  }
}, 500);
reaper.unref();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, { instances: [...instances.values()].filter(item => !item.archived).map(sanitize), formDefaults, dataDir: DATA, defaultImportPath: os.homedir() });
  if (req.method === 'GET' && url.pathname.startsWith('/api/events/')) {
    const id = url.pathname.split('/').pop(); if (!instances.has(id)) return sendJson(res, 404, { error: '实例不存在' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(`event: ready\ndata: ${JSON.stringify({ status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id) })}\n\n`);
    if (!streams.has(id)) streams.set(id, new Set()); streams.get(id).add(res); leases.delete(id); switchedAway.delete(id); req.on('close', () => { streams.get(id)?.delete(res); if (!streams.get(id)?.size) leases.set(id, Date.now() + (switchedAway.has(id) ? IDLE_MS : GRACE_MS)); }); return;
  }
  const match = url.pathname.match(/^\/api\/instances\/([^/]+)(?:\/(.*))?$/);
  try {
    if (req.method === 'PATCH' && url.pathname === '/api/defaults') {
      const data = await body(req);
      for (const key of ['simulation', 'trust-tools', 'cleanup-workspace']) if (typeof data[key] === 'boolean') formDefaults[key] = data[key];
      writeJson(DEFAULTS_STORE, formDefaults);
      return sendJson(res, 200, { formDefaults });
    }
    if (req.method === 'POST' && url.pathname === '/api/release') { const data = await body(req); if (instances.has(data.id)) { switchedAway.add(data.id); if (!streams.get(data.id)?.size) leases.set(data.id, Date.now() + IDLE_MS); } return sendJson(res, 200, { ok: true }); }
    if (req.method === 'GET' && url.pathname === '/api/runtimes') return sendJson(res, 200, { runtimes: runtimes.status() });
    const runtimeRoute = url.pathname.match(/^\/api\/runtimes\/(kiro-cli|sing-box|codex)\/(install|rollback)$/);
    if (req.method === 'POST' && runtimeRoute) {
      const [, name, action] = runtimeRoute;
      if (action === 'install') { runtimes.start(name).catch(() => {}); return sendJson(res, 202, { runtimes: runtimes.status() }); }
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
      return sendJson(res, 200, { cleaned, errors });
    }
    if (req.method === 'POST' && url.pathname === '/api/instances') {
      const data = await body(req);
      if (data.provider && !providers[data.provider]) throw new Error('不支持的 CLI 类型');
      const id = randomUUID().slice(0, 8);
      const cwd = path.join(instanceHome(id), 'workspace');
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: '工作目录不存在' });
      const item = { id, provider: data.provider || 'kiro', codexPath: data.codexPath || 'codex', simulation: data.simulation === true, name: String(data.name || providerFor(data).name + ' 配置').slice(0, 48), cwd, kiroPath: data.kiroPath || 'kiro-cli', singboxPath: data.singboxPath || 'sing-box', proxyUri: '', proxyEnabled: true };
      try { if (data.importPath && !item.simulation) await importProfile(String(data.importPath), id, item.provider); ensureProfile(id); } catch (error) { fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; }
      item.name = uniqueProfileName(item.name, instances.values());
      try { instances.set(item.id, item); save(); } catch (error) { instances.delete(item.id); fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; } return sendJson(res, 201, { instance: sanitize(item) });
    }
    if (match) {
      const [, id, action] = match; const item = instances.get(id); if (!item) return sendJson(res, 404, { error: '实例不存在' });
      if (req.method === 'PATCH' && action === 'work-state') {
        const { sessionId, value } = await body(req);
        const target = sessionId === '@new' ? item : conversations.get(id)?.get(sessionId);
        if (!target) return sendJson(res, 404, { error: '会话不存在' });
        if (!value || typeof value !== 'object' || Array.isArray(value)) return sendJson(res, 400, { error: '状态格式错误' });
        const clean = {};
        if (typeof value.draft === 'string') clean.draft = value.draft.slice(0, 200000);
        if (Array.isArray(value.queue)) clean.queue = value.queue.slice(0, 500).filter(e => e && typeof e.id === 'string' && typeof e.text === 'string').map(({ editing, ...entry }) => ({ ...entry, text: entry.text.slice(0, 200000) }));
        if (typeof value.autoCompact === 'boolean') clean.autoCompact = value.autoCompact;
        if (Number.isFinite(value.threshold)) clean.threshold = Math.min(100, Math.max(1, value.threshold));
        if (typeof value.compactionBlocked === 'boolean') clean.compactionBlocked = value.compactionBlocked;
        target.workState = { ...target.workState, ...clean };
        if (sessionId === '@new') save(); else saveConversations();
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'proxy-import') { const data = await body(req); return sendJson(res, 200, { nodes: proxyNodes(String(data.content || '')) }); }
      if (req.method === 'GET' && action === 'proxy-exit') {
        let proxy;
        if (proxyProcesses.has(id) && proxyProcesses.get(id).proxyUri !== item.proxyUri) throw new Error('代理已更改，请重连后检测');
        if (item.proxyUri && item.proxyEnabled !== false) { proxy = await startProxy(item); await waitForPort(Number(new URL(proxy).port)); }
        return sendJson(res, 200, await exitInfo(proxy));
      }
      if (req.method === 'PATCH' && !action) { const data = await body(req); if (data.importPath) {
        if (acpProcesses.has(id) || loginProcesses.has(id) || proxyProcesses.has(id)) return sendJson(res, 409, { error: '请先断开，再导入' });
        const stagingId = `import-${randomUUID()}`;
        try {
          await importProfile(String(data.importPath), stagingId, item.provider);
          for (const entry of (item.provider === 'codex' ? ['.codex'] : ['.kiro', '.config/kiro', '.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'])) {
            const src = path.join(instanceHome(stagingId), entry);
            if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(instanceHome(id), entry)), { recursive: true }); await fs.promises.cp(src, path.join(instanceHome(id), entry), { recursive: true }); }
          }
        } finally { fs.rmSync(instanceHome(stagingId), { recursive: true, force: true }); }
      } if (data.proxyUri) { const outbound = parseProxy(data.proxyUri); await checkProxyConfig(item, outbound); data.proxyUri = JSON.stringify(outbound); } if (data.cwd !== undefined) return sendJson(res, 400, { error: '请在新建会话时指定工作目录' }); item.name = uniqueProfileName(data.name || item.name, instances.values(), id); item.codexPath = data.codexPath || item.codexPath; item.kiroPath = data.kiroPath || item.kiroPath; item.singboxPath = data.singboxPath || item.singboxPath; if (data.proxyUri !== undefined) item.proxyUri = data.proxyUri; if (data.proxyEnabled !== undefined) item.proxyEnabled = Boolean(data.proxyEnabled); save(); return sendJson(res, 200, { instance: sanitize(item) }); }
      if (req.method === 'POST' && action === 'login') { if (item.simulation) return sendJson(res, 400, { error: '模拟配置无需登录，直接连接即可' }); await startLogin(item, await body(req)); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'login-cancel') { if (item.provider === 'codex') await codexLogin.cancel(id); stopChild(loginProcesses, id); if (!acpProcesses.has(id)) stopChild(proxyProcesses, id); publish(id, 'login-exit', { cancelled: true }); publish(id, 'status', { status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id) || null }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'login-input') { const data = await body(req); const proc = loginProcesses.get(id); if (!proc) return sendJson(res, 409, { error: '登录流程未运行' }); proc.stdin.write(`${String(data.text || '').slice(0, 120)}\n`); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'start') { const result = await startAcp(item); await reconnectSession(id, conversations.get(id)?.get(sessions.get(id))); return sendJson(res, 200, { ...result, session: conversations.get(id)?.get(sessions.get(id))?.session }); }
      if (req.method === 'POST' && action === 'stop') { await stopAcpAndWait(id); stopChild(proxyProcesses, id); stopChild(loginProcesses, id); markDisconnected(id); publish(id, 'status', { status: 'stopped' }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'context') {
        const data = await body(req); const sessionId = data.sessionId || sessions.get(id);
        if (!conversations.get(id)?.has(sessionId)) return sendJson(res, 409, { error: '请先创建会话' });
        const methods = extensions(initializations.get(id));
        if (!methods.includes(operation(id, 'context'))) return sendJson(res, 409, { error: '当前 CLI 未提供上下文查询' });
        const result = await rpc(id, operation(id, 'context'), { sessionId }, 20000);
        return sendJson(res, 200, { result });
      }
      // Some V3 builds implement this read-only endpoint without advertising it.
      if (req.method === 'POST' && action === 'usage') {
        const result = await rpc(id, operation(id, 'usage'), {}, 20000);
        if (!result?.success || !result.data) return sendJson(res, 502, { error: result?.message || '当前 CLI 未返回积分数据' });
        return sendJson(res, 200, { usage: result.data });
      }
      if (req.method === 'POST' && action === 'cancel') {
        const sessionId = activePrompts.get(id);
        if (!sessionId) return sendJson(res, 409, { error: '当前没有正在回复的任务' });
        cancellingPrompts.add(id);
        try { if (item.provider === 'codex') await rpc(id, 'session/cancel', { sessionId }); else notify(id, 'session/cancel', { sessionId }); } catch (error) { cancellingPrompts.delete(id); throw error; }
        for (const request of permissionRequests.values()) if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
        return sendJson(res, 200, { requested: true });
      }
      if (req.method === 'POST' && action === 'steer') {
        const data = await body(req);
        const methods = extensions(initializations.get(id));
        if (!methods.includes('_session/steer')) return sendJson(res, 409, { error: '当前 CLI 未声明支持中途插话' });
        const sessionId = activePrompts.get(id), message = String(data.text || '').trim();
        if (!sessionId || cancellingPrompts.has(id)) return sendJson(res, 409, { error: '当前没有可插话的运行任务' });
        if (!message || message.startsWith('/')) return sendJson(res, 400, { error: '插话仅支持普通消息' });
        const result = await rpc(id, '_session/steer', { sessionId, message, messageId: randomUUID() });
        if (result?.queued !== true) return sendJson(res, 409, { error: result?.dropped || '插话未被接收，内容已保留' });
        return sendJson(res, 200, { result });
      }
      if (req.method === 'POST' && action === 'prompt') { const data = await body(req); const sessionId = sessions.get(id); if (!sessionId) return sendJson(res, 409, { error: '请先创建会话' }); const content = String(data.text || '').trim(); if (!content) return sendJson(res, 400, { error: '请输入内容' }); if (activePrompts.has(id) || compactWaiters.has(`${id}:${sessionId}`)) return sendJson(res, 409, { error: '当前已有任务正在进行' }); conversations.get(id)?.get(sessionId)?.events.push({ sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content } } }); activePrompts.set(id, sessionId); try { const result = await rpc(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: content }], ...(item.simulation ? { queued: data.queued === true } : {}) }); return sendJson(res, 200, { result }); } finally { if (activePrompts.get(id) === sessionId) activePrompts.delete(id); cancellingPrompts.delete(id); } }
      if (req.method === 'POST' && (action === 'clear' || action === 'sessions')) { const data = await body(req);
        await startAcp(item);
        const automatic = !String(data.cwd || '').trim();
        const cwd = automatic ? path.join(instanceHome(id), 'workspace', 'sessions', randomUUID()) : normalizeDirectory(data.cwd);
        if (automatic) fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: '工作目录不存在' });
        let created;
        try { created = { ...await rpc(id, 'session/new', { cwd, mcpServers: [], ...(data.trustAllTools !== false ? { _meta: { kiro: { policyPreset: ['allow-all'] } } } : {}) }), cwd }; }
        catch (error) { if (automatic) { try { fs.rmdirSync(cwd); } catch {} } throw error; }
        if (automatic) { const registry = sessionRegistry(id); registry[created.sessionId] = cwd; saveSessionRegistry(id, registry); }
        const entry = rememberSession(id, created); entry.trustAllTools = data.trustAllTools !== false; publish(id, 'status', { status: 'running', sessionId: created.sessionId, session: created }); return sendJson(res, 200, { sessionId: created.sessionId, session: created, entry }); }
      if (req.method === 'POST' && action === 'select-session') { const data = await body(req); await startAcp(item); const entry = conversations.get(id)?.get(data.sessionId); if (!entry) return sendJson(res, 404, { error: '会话已结束' }); await reconnectSession(id, entry); sessions.set(id, entry.sessionId); return sendJson(res, 200, { ...entry, init: initializations.get(id) }); }
      if (req.method === 'GET' && action === 'history') {
        const history = (await listSavedSessions(id)).map(entry => ({ ...entry, canCleanWorkspace: managedWorkspace(id, entry.cwd) }));
        return sendJson(res, 200, { sessions: history });
      }
      if (req.method === 'POST' && action === 'resume-session') {
        const data = await body(req); requireSessionCapability(id, 'load');
        const saved = (await listSavedSessions(id)).find(entry => entry.sessionId === data.sessionId);
        if (!saved) return sendJson(res, 404, { error: '会话不存在或已删除' });
        const existing = conversations.get(id)?.get(saved.sessionId);
        if (existing) { await reconnectSession(id, existing); sessions.set(id, existing.sessionId); return sendJson(res, 200, { ...existing, init: initializations.get(id) }); }
        const previousSessionId = sessions.get(id);
        const entry = rememberSession(id, { sessionId: saved.sessionId, cwd: saved.cwd });
        entry.title = saved.title || '历史会话'; entry.createdAt = saved.updatedAt || entry.createdAt;
        try {
          entry.session = { ...await rpc(id, 'session/load', { sessionId: saved.sessionId, cwd: saved.cwd, mcpServers: [] }), sessionId: saved.sessionId, cwd: saved.cwd };
        } catch (error) { conversations.get(id)?.delete(saved.sessionId); if (previousSessionId) sessions.set(id, previousSessionId); else sessions.delete(id); publish(id, 'conversations', sanitize(item)); throw error; }
        publish(id, 'conversations', sanitize(item));
        return sendJson(res, 200, { ...entry, init: initializations.get(id) });
      }
      if (req.method === 'POST' && action === 'end-session') {
        const sessionId = sessions.get(id);
        if (sessionId) {
          requireSessionCapability(id, 'close'); await rpc(id, 'session/close', { sessionId });
          conversations.get(id)?.delete(sessionId); sessions.delete(id); saveConversations();
        }
        publish(id, 'conversations', sanitize(item)); return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'delete-session') {
        const data = await body(req), sessionId = data.sessionId;
        if (typeof sessionId !== 'string' || !sessionId) throw new Error('请选择会话');
        if (!acpProcesses.has(id)) return sendJson(res, 409, { error: '请先连接，再删除会话' });
        requireSessionCapability(id, 'delete');
        const canList = Boolean(initializations.get(id)?.agentCapabilities?.sessionCapabilities?.list);
        const history = canList ? await listSavedSessions(id) : [];
        let cleanupCwd;
        if (data.cleanWorkspace) {
          cleanupCwd = history.find(entry => entry.sessionId === sessionId)?.cwd
            || conversations.get(id)?.get(sessionId)?.cwd || sessionRegistry(id)[sessionId];
          if (!managedWorkspace(id, cleanupCwd)) return sendJson(res, 403, { error: '外部目录禁止删除；管理区域外或路径已改变的目录禁止删除' });
        }
        // Close first: deleting a loaded session alone can leave it alive in Kiro's cache.
        if (conversations.get(id)?.has(sessionId)) { requireSessionCapability(id, 'close'); await rpc(id, 'session/close', { sessionId }); }
        await rpc(id, 'session/delete', { sessionId });
        conversations.get(id)?.delete(sessionId); if (sessions.get(id) === sessionId) sessions.delete(id); saveConversations();
        publish(id, 'conversations', sanitize(item));
        let remaining = [], listVerified = false, workspaceCleaned = false, warning;
        if (canList) {
          try { remaining = await listSavedSessions(id); listVerified = true; }
          catch (error) { warning = `会话已删除，列表校验失败，已保留目录：${error.message}`; }
        }
        if (remaining.some(entry => entry.sessionId === sessionId)) throw new Error('CLI 仍返回该会话，未确认删除');
        try { if (data.cleanWorkspace) {
          if (!listVerified) throw new Error(warning || '当前 CLI 不提供会话列表，无法确认目录是否被其他会话使用，已保留目录');
          if (remaining.some(entry => {
            if (!entry.cwd) return false;
            const relative = path.relative(path.resolve(cleanupCwd), path.resolve(entry.cwd));
            return !relative || (relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative));
          })) throw new Error('工作目录仍有其他会话使用，已保留');
          workspaceCleaned = cleanupWorkspace(id, sessionId, cleanupCwd);
        } } catch (error) { warning = `会话已删除，目录清理失败：${error.message}`; }
        return sendJson(res, 200, { ok: true, workspaceCleaned, warning });
      }
      if (req.method === 'POST' && (action === 'model' || action === 'compact')) {
        const data = await body(req); const sessionId = sessions.get(id);
        const entry = conversations.get(id)?.get(sessionId);
        if (!entry) return sendJson(res, 409, { error: '请先创建会话' });
        if (action === 'compact') {
          const methods = extensions(initializations.get(id));
          if (!methods.includes(operation(id, 'compact'))) return sendJson(res, 409, { error: '当前 CLI 未提供压缩功能' });
          if (activePrompts.has(id) || compactWaiters.has(`${id}:${sessionId}`)) return sendJson(res, 409, { error: '请等待当前任务完成' });
          const key = `${id}:${sessionId}`;
          let settle, timer;
          const terminal = new Promise(resolve => { settle = resolve; });
          entry.workState = { ...entry.workState, compactionBlocked: true };
          saveConversations();
          compactWaiters.set(key, settle);
          try {
            const result = await rpc(id, operation(id, 'compact'), { sessionId });
            if (result?.compacted === true) settle({ status: 'completed' });
            else if (result?.compacted === false || result?.success === false || result?.error) settle({ status: 'failed', error: result.error || result.message });
            timer = setTimeout(() => settle({ status: 'unconfirmed' }), 30000);
            const outcome = await terminal;
            return sendJson(res, 200, { result, ...outcome });
          } finally { clearTimeout(timer); compactWaiters.delete(key); }
        }
        const option = entry.session.configOptions?.find(o => o.id === 'model');
        const choices = (option?.options || []).flatMap(o => o.options || [o]);
        if (!choices.some(o => o.value === data.value)) return sendJson(res, 400, { error: '模型不在当前可用列表中' });
        const result = await rpc(id, 'session/set_config_option', { sessionId, configId: 'model', value: data.value });
        if (result.configOptions) entry.session.configOptions = result.configOptions;
        return sendJson(res, 200, { result, session: entry.session });
      }
      if (req.method === 'POST' && action === 'mode') { const data = await body(req); const sessionId = sessions.get(id); if (!sessionId) return sendJson(res, 409, { error: '请先创建会话' }); const result = await rpc(id, 'session/set_mode', { sessionId, modeId: data.modeId }); return sendJson(res, 200, { result }); }
      if (req.method === 'POST' && action === 'permission') { const data = await body(req); const proc = acpProcesses.get(id); if (!proc) return sendJson(res, 409, { error: 'ACP 已停止' }); if (permissionRequests.has(`${id}:${data.requestId}`)) answerPermission(id, data.requestId, { outcome: 'selected', optionId: data.optionId, answers: data.answers }); return sendJson(res, 200, { ok: true }); }
      if (req.method === 'POST' && action === 'open-directory') {
        const data = await body(req);
        const directory = data.target === 'workspace' ? item.cwd : data.target === 'session' ? conversations.get(id)?.get(data.sessionId)?.cwd : null;
        if (!directory || !fs.statSync(directory).isDirectory()) return sendJson(res, 400, { error: '目录不存在或未选择会话' });
        const wsl = Boolean(process.env.WSL_DISTRO_NAME);
        const target = wsl ? `\\\\wsl.localhost\\${process.env.WSL_DISTRO_NAME}${path.resolve(directory).replaceAll('/', '\\')}` : directory;
        const child = systemSpawn(wsl || process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [target], { stdio: 'ignore' });
        await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
        child.unref(); return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && !action) {
        const home = instanceHome(id);
        if (fs.existsSync(home) && (fs.lstatSync(home).isSymbolicLink() || fs.realpathSync(home) !== path.resolve(home))) return sendJson(res, 403, { error: '配置目录路径已改变，禁止删除' });
        await Promise.all([stopAcpAndWait(id), stopAcpAndWait(id, proxyProcesses), stopAcpAndWait(id, loginProcesses)]);
        await fs.promises.rm(instanceHome(id), { recursive: true, force: true });
        instances.delete(id); sessions.delete(id); conversations.delete(id); initializations.delete(id); diagnostics.delete(id); proxyDefaults.delete(id); save(); saveConversations();
        for (const response of streams.get(id) || []) response.end(); streams.delete(id);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (req.method === 'GET') {
      const target = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = path.join(ROOT, 'public', path.normalize(target).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, ''));
      if (!file.startsWith(path.join(ROOT, 'public'))) return sendJson(res, 403, { error: 'forbidden' });
      const data = fs.readFileSync(file); res.writeHead(200, { 'content-type': mime(file), 'cache-control': 'no-cache' }); return res.end(data);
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
  clearInterval(reaper); clearTimeout(chatSaveTimer); saveConversations();
  for (const map of [acpProcesses, proxyProcesses, loginProcesses]) for (const id of map.keys()) stopChild(map, id);
  server.close();
  await processes.shutdown();
  process.exit(0);
});
