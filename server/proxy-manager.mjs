import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseProxy, waitForPort } from './proxy.mjs';

// Own proxy validation, process startup and environment injection in one place.
export function createProxyManager({ dataDirectory: DATA, runtimes, spawn, ensureProfile, proxyProcesses, proxyDefaults, publish }) {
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
    const config = { log: { level: 'warn', disabled: false, timestamp: false }, inbounds: [{ type: 'mixed', tag: 'local-in', listen: '127.0.0.1', listen_port }],
      outbounds: [outbound, { type: 'direct', tag: 'direct' }], route: { final: 'proxy-out' } };
    const configPath = path.join(DATA, 'profiles', item.id, 'sing-box.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    const p = spawn(await runtimes.resolve('sing-box', item.singboxPath), ['run', '-c', configPath], { stdio: ['ignore', 'ignore', 'pipe'], env: ensureProfile(item.id) });
    p.on('error', error => publish(item.id, 'log', { text: `无法启动 sing-box：${error.message}` }));
    let pendingLog = '';
    const emitLog = line => {
      const note = stripVTControlCharacters(line).trim();
      if (!note) return;
      // A remote stream cancellation alone does not establish proxy failure.
      const notify = !/connection upload closed: stream \d+ canceled by remote with error code 0\b/.test(note);
      publish(item.id, 'log', { text: `sing-box: ${note}`, notify });
    };
    p.stderr.on('data', chunk => {
      pendingLog += chunk.toString();
      const lines = pendingLog.split('\n');
      pendingLog = lines.pop();
      lines.forEach(emitLog);
    });
    p.stderr.on('end', () => { emitLog(pendingLog); pendingLog = ''; });
    p.on('exit', code => { if (proxyProcesses.get(item.id) !== p) return; proxyProcesses.delete(item.id); proxyDefaults.delete(item.id); publish(item.id, 'proxy', { running: false, code }); });
    p.once('error', () => { if (proxyProcesses.get(item.id) === p) { proxyProcesses.delete(item.id); proxyDefaults.delete(item.id); } });
    p.proxyUri = item.proxyUri;
    proxyProcesses.set(item.id, p);
    proxyDefaults.set(item.id, `http://127.0.0.1:${listen_port}`);
    return `http://127.0.0.1:${listen_port}`;
  }
  async function applyProxy(item, env) {
    if (item.proxyUri && item.proxyEnabled !== false) {
      const proxy = await startProxy(item);
      await waitForPort(Number(new URL(proxy).port));
      env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = proxy;
      env.http_proxy = env.https_proxy = env.all_proxy = proxy;
    }
  }
  return { checkProxyConfig, startProxy, applyProxy };
}
