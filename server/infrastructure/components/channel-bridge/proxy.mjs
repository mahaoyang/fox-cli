import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseChannelProxy } from '../../../../shared/policies/proxy-config.js';
import { waitForPort } from '../../network/proxy.mjs';
import { findLoopbackPort } from '../../network/proxy-config-storage.mjs';
import { findCommand } from '../shared/python-venv.mjs';

const proxyLabel = outbound => `${outbound.type}${outbound.server ? ` · ${outbound.server}:${outbound.server_port || ''}` : ''}`;
const incompleteProxy = () => Object.assign(new Error('频道代理配置不完整，请重新保存代理'), { status: 400 });

export function sanitizeProxyForUi(proxy) {
  if (!proxy) return null;
  if (!proxy.outbound && !proxy.uri) throw incompleteProxy();
  const ob = proxy.outbound || null;
  return {
    configured: true,
    enabled: proxy.enabled !== false,
    type: proxy.type || ob?.type || '',
    label: proxy.label || (ob ? proxyLabel(ob) : '已配置代理'),
  };
}

// One sing-box per channel. A channel with a proxy never falls back to a direct connection.
export function createChannelProxies({ homeDir, runtimes, readChannelMeta, updateChannelMeta }) {
  const proxiesDir = path.join(homeDir, 'proxies');
  const channelProxyProcs = new Map(); // channelId -> { child, url, sig }
  const channelProxyStarts = new Map(); // channelId -> Promise<string>

  function stopChannelProxy(channelId) {
    const entry = channelProxyProcs.get(channelId);
    if (!entry) return;
    channelProxyProcs.delete(channelId);
    try { entry.child.kill('SIGKILL'); } catch {}
  }

  process.once('exit', () => {
    for (const id of Array.from(channelProxyProcs.keys())) stopChannelProxy(id);
  });

  async function resolveSingboxBinary() {
    if (runtimes?.resolve) {
      return runtimes.resolve('sing-box');
    }
    const found = await findCommand(process.platform === 'win32' ? ['sing-box.exe', 'sing-box'] : ['sing-box']);
    if (!found) throw Object.assign(new Error('未找到 sing-box，无法启用频道代理（已阻止直连）'), { status: 500 });
    return found;
  }

  async function checkChannelOutbound(outbound) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-ch-proxy-'));
    const cfgFile = path.join(tmpDir, 'config.json');
    try {
      await fs.writeFile(cfgFile, JSON.stringify({ outbounds: [outbound], route: { final: 'proxy-out' } }), { mode: 0o600 });
      const binary = await resolveSingboxBinary();
      await new Promise((resolve, reject) => {
        const child = spawn(binary, ['check', '-c', cfgFile], { stdio: ['ignore', 'ignore', 'pipe'] });
        let errOut = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('频道代理配置校验超时')); }, 15000);
        child.stderr.on('data', d => { errOut = (errOut + d).slice(-2000); });
        child.once('error', e => { clearTimeout(timer); reject(new Error('无法校验频道代理：' + e.message)); });
        child.once('exit', code => {
          clearTimeout(timer);
          if (code === 0) return resolve();
          const sanitized = outbound.password ? errOut.replaceAll(outbound.password, '***') : errOut;
          reject(new Error('sing-box 配置校验失败：' + sanitized.trim()));
        });
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function ensureChannelProxyUrl(channelId, proxy) {
    if (!proxy) return null;
    if (!proxy.outbound && !proxy.uri) throw incompleteProxy();
    if (proxy.enabled === false) {
      throw Object.assign(new Error('该频道代理已暂停，已阻止直连；如需直连请先清除代理，或启用代理后重试'), { status: 400 });
    }
    const outbound = proxy.outbound || parseChannelProxy(proxy.uri);
    const sig = JSON.stringify(outbound);
    const existing = channelProxyProcs.get(channelId);
    if (existing && existing.sig === sig && existing.child.exitCode == null && existing.child.signalCode == null) {
      return existing.url;
    }
    if (existing) stopChannelProxy(channelId);
    if (channelProxyStarts.has(channelId)) return channelProxyStarts.get(channelId);

    const task = (async () => {
      const binary = await resolveSingboxBinary();
      const listenPort = await findLoopbackPort();
      await fs.mkdir(proxiesDir, { recursive: true, mode: 0o700 });
      const safeId = String(channelId).replace(/[^a-zA-Z0-9._-]/g, '_');
      const cfgPath = path.join(proxiesDir, `${safeId}.${process.pid}.${listenPort}.sing-box.json`);
      const cfg = {
        log: { level: 'warn', disabled: false, timestamp: false },
        inbounds: [{ type: 'mixed', tag: 'local-in', listen: '127.0.0.1', listen_port: listenPort }],
        outbounds: [outbound],
        route: { final: 'proxy-out' },
      };
      await fs.writeFile(cfgPath, JSON.stringify(cfg), { mode: 0o600 });
      const child = spawn(binary, ['run', '-c', cfgPath], { stdio: ['ignore', 'ignore', 'pipe'] });
      // The config holds proxy credentials and is only needed while sing-box starts.
      const removeConfig = () => fs.rm(cfgPath, { force: true }).catch(() => {});
      let lastErr = '';
      child.stderr.on('data', d => { lastErr = (lastErr + d).slice(-1000); });
      const url = `http://127.0.0.1:${listenPort}`;
      const entry = { child, url, sig };
      channelProxyProcs.set(channelId, entry);
      child.once('exit', () => {
        if (channelProxyProcs.get(channelId) === entry) channelProxyProcs.delete(channelId);
      });
      child.once('error', () => {
        if (channelProxyProcs.get(channelId) === entry) channelProxyProcs.delete(channelId);
      });
      try {
        await waitForPort(listenPort, 5000).finally(removeConfig);
        if (channelProxyProcs.get(channelId) !== entry || child.exitCode != null || child.signalCode != null) {
          throw new Error('频道代理进程异常退出，已阻止直连');
        }
        return url;
      } catch (err) {
        stopChannelProxy(channelId);
        const detail = outbound.password ? lastErr.replaceAll(outbound.password, '***') : lastErr;
        throw Object.assign(
          new Error(`频道代理启动失败，已阻止直连：${err.message}${detail.trim() ? ` (${detail.trim()})` : ''}`),
          { status: 500 }
        );
      }
    })().finally(() => {
      if (channelProxyStarts.get(channelId) === task) channelProxyStarts.delete(channelId);
    });
    channelProxyStarts.set(channelId, task);
    return task;
  }

  async function getChannelProxy(channelId) {
    if (!channelId) return null;
    const meta = await readChannelMeta();
    return meta[channelId]?.proxy || null;
  }

  async function saveChannelProxy(channelId, { uri, enabled = true, clear = false } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const trimmed = uri === undefined ? '' : String(uri || '').trim();
    let outbound;
    if (!clear && trimmed) {
      try {
        outbound = parseChannelProxy(trimmed);
      } catch (err) {
        throw Object.assign(new Error(err.message || '代理配置解析失败'), { status: 400 });
      }
      await checkChannelOutbound(outbound);
    }
    const proxy = await updateChannelMeta(meta => {
      if (clear) {
        if (meta[id]) delete meta[id].proxy;
      } else if (outbound) {
        meta[id] = { ...meta[id], proxy: { outbound, type: outbound.type, label: proxyLabel(outbound), enabled: Boolean(enabled) } };
      } else if (meta[id]?.proxy) {
        meta[id].proxy.enabled = Boolean(enabled);
      }
      return meta[id]?.proxy;
    });
    if (clear || outbound || !enabled) stopChannelProxy(id);
    return { channelId: id, proxy: sanitizeProxyForUi(proxy) };
  }

  return { getChannelProxy, ensureChannelProxyUrl, saveChannelProxy, stopChannelProxy };
}
