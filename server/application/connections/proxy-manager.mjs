import { createProxyDiagnostics } from '../../infrastructure/network/proxy-diagnostics.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { stripVTControlCharacters } from 'node:util';
import { parseProxy, waitForPort } from '../../infrastructure/network/proxy.mjs';

// Own proxy validation, process startup and environment injection in one place.
export function createProxyManager({ dataDirectory: DATA, runtimes, spawn, ensureProfile, proxyProcesses, proxyDefaults, publish, onFailure = () => {}, logRuntime = () => {} }) {
  async function checkProxyConfig(item, outbound, binaryOverride) {
    const directory = fs.mkdtempSync(path.join(DATA, '.proxy-check-'));
    const file = path.join(directory, 'config.json');
    try {
      fs.writeFileSync(file, JSON.stringify({ outbounds: [outbound], route: { final: 'proxy-out' } }), { mode: 0o600 });
      const binary = binaryOverride || await runtimes.resolve('sing-box', item.singboxPath);
      await new Promise((resolve, reject) => {
        const child = spawn(binary, ['check', '-c', file], { stdio: ['ignore','ignore','pipe'], env: ensureProfile(item.id) });
        let error = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('代理配置校验超时，原配置已保留')); }, 15000);
        child.stderr.on('data', data => { error = (error + data).slice(-2000); });
        child.once('error', e => { clearTimeout(timer); reject(new Error('无法校验代理：' + e.message)); });
        child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('sing-box 配置校验失败：' + (outbound.password ? error.replaceAll(outbound.password, '***') : error))); });
      });
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  }
  const starts = new Map();
  const diagnostics = createProxyDiagnostics();
  async function startProxy(item, { signal } = {}) {
    if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
    if (starts.has(item.id)) return starts.get(item.id);
    const task = startProxyOnce(item, { signal });
    starts.set(item.id, task);
    try { return await task; } finally { if (starts.get(item.id) === task) starts.delete(item.id); }
  }
  async function startProxyOnce(item, { signal } = {}) {
    if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
    if (!item.proxyUri) throw new Error('请先配置代理 URI');
    if (proxyProcesses.has(item.id)) return proxyDefaults.get(item.id);
    const outbound = parseProxy(item.proxyUri);
    // Ask the OS for a free port: profile ID hashes can collide across accounts.
    const listen_port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(error => error ? reject(error) : resolve(port)); });
    });
    const config = { log: { level: 'warn', disabled: false, timestamp: false }, inbounds: [{ type: 'mixed', tag: 'local-in', listen: '127.0.0.1', listen_port }],
      outbounds: [outbound], route: { final: 'proxy-out' } };
    const configPath = path.join(DATA, 'profiles', item.id, 'sing-box.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    const p = spawn(await runtimes.resolve('sing-box', item.singboxPath), ['run', '-c', configPath], { stdio: ['ignore', 'ignore', 'pipe'], env: ensureProfile(item.id) });
    logRuntime({ source: 'proxy', profileId: item.id, event: 'started', pid: p.pid, executable: 'sing-box' });
    let pendingLog = '';
    const emitLog = line => {
      const note = stripVTControlCharacters(line).trim().slice(-8192);
      if (!note) return;
      const sanitized = outbound.password ? note.replaceAll(outbound.password, '***') : note;
      logRuntime({ source: 'proxy', profileId: item.id, event: 'stderr', text: sanitized });
      publish(item.id, 'log', diagnostics.record(item.id, sanitized));
    };
    p.stderr.on('data', chunk => {
      pendingLog += chunk.toString();
      const lines = pendingLog.split('\n');
      pendingLog = lines.pop().slice(-8192);
      lines.forEach(emitLog);
    });
    p.stderr.on('end', () => { emitLog(pendingLog); pendingLog = ''; });
    const failed = error => {
      if (proxyProcesses.get(item.id) !== p) return;
      proxyProcesses.delete(item.id); proxyDefaults.delete(item.id);
      publish(item.id, 'proxy', { running: false, error: error.message });
      onFailure(item.id, error);
    };
    p.on('exit', (code, signal) => {
      logRuntime({ source: 'proxy', profileId: item.id, event: 'exited', code, signal });
      failed(new Error(`代理进程已退出 (${code})，已阻止直连，请重连`));
    });
    p.once('error', error => {
      logRuntime({ source: 'proxy', profileId: item.id, event: 'process-error', error: error.message });
      failed(new Error(`代理无法启动：${error.message}，已阻止直连`));
    });
    p.proxyUri = item.proxyUri;
    proxyProcesses.set(item.id, p);
    proxyDefaults.set(item.id, `http://127.0.0.1:${listen_port}`);
    try {
      await waitForPort(listen_port, 5000, signal);
      if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
      if (proxyProcesses.get(item.id) !== p || p.exitCode != null || p.signalCode != null) throw new Error('代理进程未运行，已阻止直连');
      return proxyDefaults.get(item.id);
    } catch (error) { failed(error); p.kill('SIGKILL'); throw error; }
  }
  function assertProxy(item, env) {
    if (!item.proxyUri || item.simulation) return;
    const child = proxyProcesses.get(item.id);
    if (item.proxyEnabled === false || !child || child.proxyUri !== item.proxyUri || child.exitCode != null || child.signalCode != null || (env && env.HTTP_PROXY !== proxyDefaults.get(item.id))) {
      throw new Error('代理已暂停或中断，此配置禁止直连，请重连');
    }
  }
  async function applyProxy(item, env, { signal } = {}) {
    if (item.proxyUri) {
      if (item.proxyEnabled === false) throw new Error('代理已暂停，此配置禁止直连，请启用代理后连接');
      const proxy = await startProxy(item, { signal });
      // Local control planes and tool callbacks must stay on this machine.
      // Never inherit wildcard/domain/LAN bypasses from the host environment.
      env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1,::1,[::1]';
      env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = proxy;
      env.http_proxy = env.https_proxy = env.all_proxy = proxy;
      assertProxy(item, env);
    }
  }
  return { checkProxyConfig, startProxy, applyProxy, assertProxy, proxyDiagnostics: diagnostics.get, forgetProxyDiagnostics: diagnostics.forget };
}
