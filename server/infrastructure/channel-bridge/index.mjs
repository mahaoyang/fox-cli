import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { ensureHostEntry } from './entry.mjs';
import { openInFileManager } from '../files/file-manager.mjs';
import { normalizeDirectory } from '../files/paths.mjs';
import { waitForPort } from '../network/proxy.mjs';
import { parseChannelProxy } from '../../../shared/policies/proxy-config.js';
import { prepareStoredZip, readZip, openZipFile } from './zip.mjs';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';

function venvBin(venvDir, name) {
  return IS_WIN
    ? path.join(venvDir, 'Scripts', `${name}.exe`)
    : path.join(venvDir, 'bin', name);
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findCommand(candidates) {
  for (const cmd of candidates) {
    try {
      await execFileAsync(cmd, ['--version'], { timeout: 5000 });
      return cmd;
    } catch {
      // try next
    }
  }
  return null;
}

export function createChannelBridgeService({ ROOT, DATA, runtimes = null, background = true }) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const dataDir = normalizeDirectory(process.env.CHANNEL_BRIDGE_DATA_DIR?.trim() || path.join(homeDir, 'data'));
  const keysDir = path.join(homeDir, 'keys');
  const tokensDir = path.join(keysDir, 'tokens');
  const proxiesDir = path.join(homeDir, 'proxies');
  const venvDir = path.join(homeDir, 'venv');
  const wheelDir = path.join(ROOT, 'vendor', 'channel-bridge');
  const stampPath = path.join(venvDir, '.installed-wheel');

  let installPromise = null;
  const authJobs = new Map(); // channelId -> { status, authUrl, error, child, startedAt, finishedAt }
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
    const found = await findCommand(IS_WIN ? ['sing-box.exe', 'sing-box'] : ['sing-box']);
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

  async function getFreePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        srv.close(err => (err ? reject(err) : resolve(port)));
      });
    });
  }

  async function ensureChannelProxyUrl(channelId, proxy) {
    if (!proxy) return null;
    if (!proxy.outbound && !proxy.uri) {
      throw Object.assign(new Error('频道代理配置不完整，请重新保存代理'), { status: 400 });
    }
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
      const listenPort = await getFreePort();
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

  function sanitizeProxyForUi(proxy) {
    if (!proxy) return null;
    if (!proxy.outbound && !proxy.uri) {
      throw Object.assign(new Error('频道代理配置不完整，请重新保存代理'), { status: 400 });
    }
    const ob = proxy.outbound || null;
    return {
      configured: true,
      enabled: proxy.enabled !== false,
      type: proxy.type || ob?.type || '',
      label: proxy.label || (ob ? `${ob.type}${ob.server ? ` · ${ob.server}:${ob.server_port || ''}` : ''}` : '已配置代理'),
    };
  }

  async function findBundledWheel() {
    if (!(await exists(wheelDir))) return null;
    const entries = await fs.readdir(wheelDir);
    const wheels = entries.filter(f => f.endsWith('.whl')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!wheels.length) return null;
    const name = wheels[wheels.length - 1];
    const fullPath = path.join(wheelDir, name);
    const digest = createHash('sha256').update(await fs.readFile(fullPath)).digest('hex');
    return { name, fullPath, stamp: `${name}:sha256:${digest}` };
  }

  async function ensureDirs() {
    await fs.mkdir(keysDir, { recursive: true });
    await fs.mkdir(tokensDir, { recursive: true });
  }

  async function ensureInstalled() {
    const wheel = await findBundledWheel();
    if (!wheel) {
      throw Object.assign(new Error('未找到内置的 channel-bridge 安装包 (.whl)'), { status: 500 });
    }
    const bridgeBin = venvBin(venvDir, 'channel-bridge');
    if (await exists(bridgeBin)) {
      try {
        const currentStamp = (await fs.readFile(stampPath, 'utf8')).trim();
        if (currentStamp === wheel.stamp) return bridgeBin;
      } catch {
        // reinstall
      }
    }
    if (installPromise) return installPromise;
    installPromise = (async () => {
      await ensureDirs();
      const uvCmd = await findCommand(['uv']);
      const pyBin = venvBin(venvDir, 'python');
      if (uvCmd) {
        if (!(await exists(pyBin))) {
          await execFileAsync(uvCmd, ['venv', venvDir], { timeout: 60000 });
        }
        await execFileAsync(
          uvCmd,
          ['pip', 'install', '--python', pyBin, '--index-strategy', 'unsafe-best-match', '--force-reinstall', wheel.fullPath],
          { timeout: 120000 }
        );
      } else {
        const pythonCmd = await findCommand(IS_WIN ? ['python', 'py'] : ['python3', 'python']);
        if (!pythonCmd) {
          throw Object.assign(new Error('未检测到 Python 3 或 uv，无法初始化 channel-bridge'), { status: 500 });
        }
        if (!(await exists(pyBin))) {
          await execFileAsync(pythonCmd, ['-m', 'venv', venvDir], { timeout: 60000 });
        }
        await execFileAsync(pyBin, ['-m', 'pip', 'install', '--force-reinstall', wheel.fullPath], { timeout: 120000 });
      }
      await fs.writeFile(stampPath, wheel.stamp, 'utf8');
      return bridgeBin;
    })().finally(() => {
      installPromise = null;
    });
    return installPromise;
  }

  function bridgeEnv(localProxyUrl = null, channelId = '') {
    const env = {
      ...process.env,
      CHANNEL_BRIDGE_HOME: homeDir,
      CHANNEL_BRIDGE_DATA_DIR: dataDir,
      CHANNEL_BRIDGE_ENVELOPE: '1',
      PYTHONIOENCODING: 'utf-8',
      // Tells the bridge which channel's network route was applied.
      CHANNEL_BRIDGE_VIA_HOST: channelId || 'none',
    };
    // The channel's route to YouTube is separate from whatever proxy the caller
    // (an agent, a shell) uses for itself: never inherit that one, or the channel
    // would show YouTube a different IP depending on who ran the command.
    for (const key of Object.keys(env)) {
      if (/^(https?|all|no)_proxy$/i.test(key)) delete env[key];
    }
    // Only Fox's own UI actions count as confirmed by a person.
    delete env.CHANNEL_BRIDGE_USER_CONFIRMED;
    if (localProxyUrl) {
      env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1,::1,[::1]';
      env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = localProxyUrl;
      env.http_proxy = env.https_proxy = env.all_proxy = localProxyUrl;
    }
    return env;
  }

  // Pass-through for agents: long uploads, so no timeout or output buffering.
  async function runCli(args) {
    if (!(await exists(venvBin(venvDir, 'channel-bridge')))) {
      throw new Error('频道工具尚未初始化，请先在 Fox 打开「频道管理」');
    }
    const bin = await ensureInstalled();
    const route = await runBridge(['--describe-host-route', ...args], { confirmed: false });
    const channelId = route?.online ? route.channel_id : '';
    const url = channelId ? await ensureChannelProxyUrl(channelId, await getChannelProxy(channelId)) : null;
    return new Promise((resolve, reject) => {
      const child = spawn(bin, ['--envelope', ...args], { env: bridgeEnv(url, channelId), stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
  }

  async function runBridge(args, { timeout = 60000, channelId = '', confirmed = true } = {}) {
    const bin = await ensureInstalled();
    const proxy = channelId ? await getChannelProxy(channelId) : null;
    const localProxyUrl = channelId ? await ensureChannelProxyUrl(channelId, proxy) : null;
    const env = bridgeEnv(localProxyUrl, channelId);
    if (confirmed) env.CHANNEL_BRIDGE_USER_CONFIRMED = '1';
    return new Promise((resolve, reject) => {
      execFile(bin, ['--envelope', ...args], { env, timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
        const raw = (stdout || '').trim();
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
              if (parsed.ok) return resolve(parsed.data);
              const e = new Error(parsed.error?.message || 'channel-bridge 执行失败');
              e.code = parsed.error?.code || 'INTERNAL_ERROR';
              e.status = (e.code === 'AUTH_REQUIRED' || e.code === 'CREDENTIALS_MISSING') ? 400 : 500;
              return reject(e);
            }
          } catch {
            // fall through
          }
        }
        if (err) {
          const e = new Error((stderr || err.message || 'channel-bridge 执行失败').trim());
          e.status = 500;
          return reject(e);
        }
        resolve(null);
      });
    });
  }

  function maskSecret(value) {
    const s = String(value || '').trim();
    if (!s) return '';
    if (s.length <= 8) return '••••' + s.slice(-2);
    return `${s.slice(0, 6)}••••••${s.slice(-4)}`;
  }

  const DEFAULT_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';

  function parseOAuthClientConfig(raw) {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== 'object') return null;
      const cfg = parsed.oauth_client || parsed.installed || parsed.web || parsed;
      if (cfg && typeof cfg === 'object' && cfg.client_id && cfg.client_secret) {
        return {
          client_id: String(cfg.client_id),
          client_secret: String(cfg.client_secret),
          token_uri: String(cfg.token_uri || DEFAULT_OAUTH_TOKEN_URI),
        };
      }
    } catch {}
    return null;
  }

  function extractClientSecretPreview(raw) {
    const cfg = parseOAuthClientConfig(raw);
    if (cfg?.client_id) return `client_id: ${maskSecret(cfg.client_id)}`;
    return 'JSON 已配置';
  }

  const platformKeysPath = path.join(keysDir, 'platform-keys.json');
  const channelMetaPath = path.join(homeDir, 'channel-meta.json');

  async function readChannelMeta() {
    try {
      const meta = JSON.parse(await fs.readFile(channelMetaPath, 'utf8'));
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('格式无效');
      return meta;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw new Error('无法读取频道配置，已停止操作，请检查频道配置文件', { cause: error });
    }
  }

  let channelMetaWrites = Promise.resolve();
  function updateChannelMeta(update) {
    const task = channelMetaWrites.then(async () => {
      const meta = await readChannelMeta();
      const result = update(meta);
      await ensureDirs();
      const temp = channelMetaPath + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temp, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
        await fs.rename(temp, channelMetaPath);
      } finally {
        await fs.rm(temp, { force: true }).catch(() => {});
      }
      return result;
    });
    channelMetaWrites = task.catch(() => {});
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
        const label = `${outbound.type}${outbound.server ? ` · ${outbound.server}:${outbound.server_port || ''}` : ''}`;
        meta[id] = { ...meta[id], proxy: { outbound, type: outbound.type, label, enabled: Boolean(enabled) } };
      } else if (meta[id]?.proxy) {
        meta[id].proxy.enabled = Boolean(enabled);
      }
      return meta[id]?.proxy;
    });
    if (clear || outbound || !enabled) stopChannelProxy(id);
    return { channelId: id, proxy: sanitizeProxyForUi(proxy) };
  }

  async function readAllPlatformKeys() {
    await ensureDirs();
    let list = [];
    try {
      const raw = await fs.readFile(platformKeysPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }

    // Auto-import existing standardized youtube.json (Schema v1), or legacy YTAPI.txt / client_secret*.json
    let changed = false;
    const ytCredPath = path.join(keysDir, 'youtube.json');
    if (await exists(ytCredPath)) {
      try {
        const ytCred = JSON.parse(await fs.readFile(ytCredPath, 'utf8'));
        if (ytCred?.api_key && !list.some(k => k.platform === 'youtube' && k.kind === 'api_key')) {
          list.push({
            id: 'yt-api-default',
            platform: 'youtube',
            name: 'YouTube Data API Key',
            fileName: 'youtube.json',
            kind: 'api_key',
            value: String(ytCred.api_key).trim(),
            active: true,
            updatedAt: Date.now(),
          });
          changed = true;
        }
        const oauthCfg = parseOAuthClientConfig(ytCred);
        if (oauthCfg && !list.some(k => k.platform === 'youtube' && k.kind === 'oauth_json')) {
          list.push({
            id: 'yt-oauth-default',
            platform: 'youtube',
            name: 'YouTube OAuth Client',
            fileName: 'youtube.json',
            kind: 'oauth_json',
            value: JSON.stringify(oauthCfg, null, 2),
            active: true,
            updatedAt: Date.now(),
          });
          changed = true;
        }
      } catch {
        // ignore invalid youtube.json
      }
    }

    const apiKeyPath = path.join(keysDir, 'YTAPI.txt');
    if ((await exists(apiKeyPath)) && !list.some(k => k.platform === 'youtube' && k.kind === 'api_key')) {
      const val = (await fs.readFile(apiKeyPath, 'utf8')).trim();
      if (val) {
        list.push({
          id: 'yt-api-default',
          platform: 'youtube',
          name: 'YouTube Data API Key',
          fileName: 'YTAPI.txt',
          kind: 'api_key',
          value: val,
          active: true,
          updatedAt: Date.now(),
        });
        changed = true;
      }
    }
    const entries = await fs.readdir(keysDir).catch(() => []);
    const clientSecretFile = entries.find(f => f.startsWith('client_secret') && f.endsWith('.json')) || null;
    if (clientSecretFile && !list.some(k => k.platform === 'youtube' && k.kind === 'oauth_json')) {
      const val = (await fs.readFile(path.join(keysDir, clientSecretFile), 'utf8')).trim();
      if (val) {
        list.push({
          id: 'yt-oauth-default',
          platform: 'youtube',
          name: 'Google OAuth client_secret',
          fileName: clientSecretFile,
          kind: 'oauth_json',
          value: val,
          active: true,
          updatedAt: Date.now(),
        });
        changed = true;
      }
    }
    if (changed) {
      await writeAllPlatformKeys(list);
      await syncActiveYoutubeFiles(list);
    }
    return list;
  }

  async function writeAllPlatformKeys(list) {
    await ensureDirs();
    await fs.writeFile(platformKeysPath, JSON.stringify(list, null, 2) + '\n', 'utf8');
  }

  async function syncActiveYoutubeFiles(list) {
    await ensureDirs();
    const activeApiKey = list.find(k => k.platform === 'youtube' && k.kind === 'api_key' && k.active)
      || list.find(k => k.platform === 'youtube' && k.kind === 'api_key');
    const activeSecret = list.find(k => k.platform === 'youtube' && k.kind === 'oauth_json' && k.active)
      || list.find(k => k.platform === 'youtube' && k.kind === 'oauth_json');

    const ytCredPath = path.join(keysDir, 'youtube.json');
    const apiKey = activeApiKey?.value ? activeApiKey.value.trim() : '';
    const oauthClient = activeSecret?.value ? parseOAuthClientConfig(activeSecret.value) : null;

    if (apiKey || oauthClient) {
      const payload = {
        schema_version: 1,
        platform: 'youtube',
        ...(apiKey ? { api_key: apiKey } : {}),
        ...(oauthClient ? { oauth_client: oauthClient } : {}),
      };
      await fs.writeFile(ytCredPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } else {
      await fs.rm(ytCredPath, { force: true });
    }
  }

  async function readChannelToken(channelId, platform = 'youtube') {
    for (const candidate of [path.join(tokensDir, platform, `${channelId}.json`), path.join(tokensDir, `${channelId}.json`)]) {
      if (await exists(candidate)) {
        try {
          return JSON.parse(await fs.readFile(candidate, 'utf8'));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  async function writeChannelToken(channelId, tokenData, platform = 'youtube') {
    if (!tokenData || typeof tokenData !== 'object') return;
    const dir = path.join(tokensDir, platform);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, `${channelId}.json`);
    await fs.writeFile(target, JSON.stringify(tokenData, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  async function collectAssetFiles(rootDir, baseDir = rootDir, list = []) {
    let entries;
    try {
      entries = await fs.readdir(rootDir, { withFileTypes: true });
    } catch {
      return list;
    }
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue;
      const full = path.join(rootDir, entry.name);
      if (entry.isDirectory()) {
        await collectAssetFiles(full, baseDir, list);
      } else if (entry.isFile()) {
        const rel = path.relative(baseDir, full).split(path.sep).join('/');
        list.push({ rel, full });
      }
    }
    return list;
  }

  async function exportChannelBundle({ channelIds } = {}) {
    await ensureDirs();
    const filterSet = Array.isArray(channelIds)
      ? new Set(channelIds.map(id => String(id || '').trim()).filter(Boolean))
      : null;
    const platformKeys = await readAllPlatformKeys();
    const channelMeta = await readChannelMeta();
    const rawChannels = await runBridge(['channel', 'list']) || [];
    const channels = [];
    const tokens = {};
    for (const ch of rawChannels) {
      const id = String(ch.channel_id || ch.id || '').trim();
      if (!id || ch.status === 'archived') continue;
      if (filterSet && !filterSet.has(id)) continue;
      const platform = ch.platform || 'youtube';
      channels.push({
        channel_id: id,
        name: ch.name || id,
        youtube_channel_id: ch.youtube_channel_id || '',
        language: ch.language || 'zh',
        tone: ch.tone_guide || ch.tone || '',
        platform,
      });
      const token = await readChannelToken(id, platform);
      if (token) tokens[id] = token;
    }
    const exportedMeta = {};
    for (const ch of channels) {
      if (channelMeta[ch.channel_id]) exportedMeta[ch.channel_id] = channelMeta[ch.channel_id];
    }
    const manifest = {
      schema_version: 1,
      type: 'fox-channel-bundle',
      exported_at: new Date().toISOString(),
      platformKeys,
      channels,
      channelMeta: exportedMeta,
      tokens,
    };
    const zipEntries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
    ];
    for (const ch of channels) {
      const avFile = avatarPath(ch.channel_id);
      if (avFile && await exists(avFile)) {
        try {
          zipEntries.push({ name: `avatars/${ch.channel_id}`, filePath: avFile });
        } catch {}
      }
    }
    const assetsRoot = path.join(dataDir, 'assets');
    const assetFiles = await collectAssetFiles(assetsRoot);
    for (const file of assetFiles) {
      if (filterSet) {
        const m = String(file.rel || '').replace(/\\/g, '/').match(/^channels\/([^/]+)\//);
        if (m && !filterSet.has(m[1])) continue;
      }
      zipEntries.push({ name: `assets/${file.rel}`, filePath: file.full });
    }
    return prepareStoredZip(zipEntries);
  }

  async function importChannelBundle({ buffer, filePath, dryRun = false, decisions = {} } = {}) {
    let zipReader = null;
    let zipEntries;
    const maxManifestBytes = 20 * 1024 * 1024;
    if (filePath) {
      try {
        zipReader = await openZipFile(filePath);
        zipEntries = zipReader.entries;
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法解析 ZIP 备份文件'), { status: 400 });
      }
    } else {
      if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 22) {
        throw Object.assign(new Error('请提供有效的 .zip 频道全量备份文件'), { status: 400 });
      }
      try {
        zipEntries = readZip(buffer);
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法解析 ZIP 备份文件'), { status: 400 });
      }
    }
    try {
      const manifestEntry = zipEntries.find(e => e.name === 'manifest.json');
      if (!manifestEntry) {
        throw Object.assign(new Error('ZIP 备份缺少 manifest.json'), { status: 400 });
      }
      let manifestBuf;
      try {
        manifestBuf = zipReader ? await zipReader.readEntry(manifestEntry, maxManifestBytes) : manifestEntry.data;
        if (manifestBuf.length > maxManifestBytes) throw new Error('备份清单过大');
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法读取 manifest.json'), { status: 400 });
      }
      let bundle;
      try {
        bundle = JSON.parse(manifestBuf.toString('utf8'));
      } catch {
        throw Object.assign(new Error('ZIP 备份中的 manifest.json 格式无效'), { status: 400 });
      }
      if (!bundle || typeof bundle !== 'object' || bundle.type !== 'fox-channel-bundle') {
        throw Object.assign(new Error('无效的频道全量备份文件（缺少 fox-channel-bundle 标识）'), { status: 400 });
      }
      await ensureDirs();
      const incomingKeys = Array.isArray(bundle.platformKeys) ? bundle.platformKeys : [];
      const incomingChannels = Array.isArray(bundle.channels) ? bundle.channels : [];
      const incomingIds = new Set();
      for (const ch of incomingChannels) {
        const id = typeof ch?.channel_id === 'string' ? ch.channel_id.trim() : '';
        if (!/^[A-Za-z0-9_-]+$/.test(id) || incomingIds.has(id) || (ch.platform && ch.platform !== 'youtube')) {
          throw Object.assign(new Error('备份含有无效或重复的频道标识'), { status: 400 });
        }
        incomingIds.add(id);
      }
      const incomingMeta = bundle.channelMeta && typeof bundle.channelMeta === 'object' ? bundle.channelMeta : {};
      const incomingTokens = bundle.tokens && typeof bundle.tokens === 'object' ? bundle.tokens : {};
      const assetPaths = new Set();
      const incomingAssets = zipEntries
        .filter(entry => entry.name.startsWith('assets/') && entry.name.length > 'assets/'.length)
        .map(entry => {
          const parts = entry.name.slice('assets/'.length).split('/');
          const normalized = IS_WIN ? parts.map(part => part.replace(/[. ]+$/, '')) : parts;
          if (normalized.some(part => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part)
              || (IS_WIN && /[<>"|?*]/.test(part)))) {
            throw Object.assign(new Error('备份含有无效的素材路径'), { status: 400 });
          }
          const rel = normalized.join('/');
          const key = IS_WIN ? rel.toLowerCase() : rel;
          if (assetPaths.has(key)) throw Object.assign(new Error('备份中的素材路径发生冲突'), { status: 400 });
          assetPaths.add(key);
          return { rel, entry, data: entry.data };
        });
      const incomingAvatars = new Map();
      for (const e of zipEntries) {
        if (e.name.startsWith('avatars/') && e.name.length > 'avatars/'.length) {
          const avId = e.name.slice('avatars/'.length).trim();
          if (/^[A-Za-z0-9_-]+$/.test(avId)) incomingAvatars.set(avId, e);
        }
      }
      const assetsRoot = path.join(dataDir, 'assets');
      const existingKeys = await readAllPlatformKeys();
      const existingChannels = await runBridge(['channel', 'list']) || [];
      const existingChannelMap = new Map(existingChannels.map(ch => [String(ch.channel_id || ch.id || '').trim(), ch]));

      const findMatchingKeyIndex = (keys, item) => keys.findIndex(k =>
        (item.id && k.id === item.id)
        || (k.platform === (item.platform || 'youtube') && k.kind === (item.kind || 'api_key') && k.name === (item.name || ''))
      );

      const conflicts = [];
      for (const item of incomingKeys) {
        if (!item || typeof item !== 'object' || !item.value) continue;
        const idx = findMatchingKeyIndex(existingKeys, item);
        if (idx >= 0) {
          const keyId = item.id || `${item.platform || 'youtube'}:${item.kind || 'api_key'}:${item.name || ''}`;
          conflicts.push({
            scope: 'key',
            id: keyId,
            label: `平台 Key「${item.name || existingKeys[idx].name || keyId}」(${item.platform || 'youtube'})`,
          });
        }
      }

      // Count assets per channel so channel-level conflicts summarize their assets without per-file prompts.
      const channelAssetCounts = new Map();
      const sharedConflictAssets = [];
      const parseChannelAssetRel = (rel) => {
        const m = rel.match(/^channels\/([^/]+)\/(.+)$/);
        return m ? { channelId: m[1], subRel: m[2] } : null;
      };
      for (const asset of incomingAssets) {
        const parsed = parseChannelAssetRel(asset.rel);
        if (parsed) {
          channelAssetCounts.set(parsed.channelId, (channelAssetCounts.get(parsed.channelId) || 0) + 1);
          continue;
        }
        const target = path.resolve(assetsRoot, asset.rel);
        if (!target.startsWith(path.resolve(assetsRoot) + path.sep)) continue;
        if (await exists(target)) sharedConflictAssets.push(asset.rel);
      }

      for (const ch of incomingChannels) {
        const id = String(ch?.channel_id || '').trim();
        if (!id) continue;
        if (existingChannelMap.has(id)) {
          const cur = existingChannelMap.get(id);
          const assetCount = channelAssetCounts.get(id) || 0;
          const assetHint = assetCount ? ` · 含 ${assetCount} 个素材` : '';
          conflicts.push({
            scope: 'channel',
            id,
            label: `频道「${ch.name || cur.name || id}」(${id}${assetHint})`,
          });
        }
      }
      if (sharedConflictAssets.length) {
        conflicts.push({
          scope: 'shared_assets',
          id: 'shared',
          label: `全局共享素材（${sharedConflictAssets.length} 个已有文件）`,
        });
      }

      if (dryRun) {
        return { dryRun: true, conflicts, counts: { keys: incomingKeys.length, channels: incomingChannels.length, assets: incomingAssets.length } };
      }

      const keyDecisions = decisions?.keys || {};
      const channelDecisions = decisions?.channels || {};
      const assetDecisions = decisions?.assets || {};
      const sharedDecision = decisions?.sharedAssets || assetDecisions.shared || 'skip';
      let keysAdded = 0, keysOverwritten = 0, keysRenamed = 0, keysSkipped = 0;
      let channelsAdded = 0, channelsOverwritten = 0, channelsRenamed = 0, channelsSkipped = 0;
      let assetsAdded = 0, assetsOverwritten = 0, assetsRenamed = 0, assetsSkipped = 0;

      const nextKeys = [...existingKeys];
      for (const item of incomingKeys) {
        if (!item || typeof item !== 'object' || !item.value) continue;
        const keyId = item.id || `${item.platform || 'youtube'}:${item.kind || 'api_key'}:${item.name || ''}`;
        const idx = findMatchingKeyIndex(nextKeys, item);
        if (idx >= 0) {
          const action = keyDecisions[keyId] || 'skip';
          if (action === 'overwrite') {
            nextKeys[idx] = { ...nextKeys[idx], ...item, id: nextKeys[idx].id };
            keysOverwritten++;
          } else if (action === 'rename') {
            const baseName = item.name || nextKeys[idx].name || item.platform || 'Key';
            nextKeys.push({ ...item, id: randomUUID(), name: `${baseName} (导入)`, active: false });
            keysRenamed++;
          } else {
            keysSkipped++;
            continue;
          }
        } else {
          nextKeys.push({ ...item, id: item.id || randomUUID() });
          keysAdded++;
        }
      }
      if (keysAdded || keysOverwritten || keysRenamed) {
        await writeAllPlatformKeys(nextKeys);
        await syncActiveYoutubeFiles(nextKeys);
      }

      const usedChannelIds = new Set([
        ...existingChannelMap.keys(),
        ...incomingIds,
        ...await fs.readdir(path.join(assetsRoot, 'channels')).catch(error => {
          if (error.code === 'ENOENT') return [];
          throw error;
        }),
      ]);
      const allocRenamedChannelId = (baseId) => {
        let n = 2;
        let candidate = `${baseId}_${n}`;
        while (usedChannelIds.has(candidate)) { n++; candidate = `${baseId}_${n}`; }
        usedChannelIds.add(candidate);
        return candidate;
      };
      const channelTargetIdMap = new Map();
      const channelActionMap = new Map();

      const metaUpdates = Object.create(null);
      const missingAvatars = [];
      for (const ch of incomingChannels) {
        const id = String(ch?.channel_id || '').trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
        const existsLocally = existingChannelMap.has(id);
        let targetId = id;
        const action = existsLocally ? channelDecisions[id] || 'skip' : 'add';
        if (existsLocally && action !== 'overwrite' && action !== 'rename') {
          channelActionMap.set(id, 'skip');
          channelsSkipped++;
          continue;
        }
        channelActionMap.set(id, action);
        if (action === 'rename') targetId = allocRenamedChannelId(id);
        const name = String(ch.name || id);
        await addChannel({
          channelId: targetId,
          name: action === 'rename' ? `${name} (导入)` : name,
          language: String(ch.language || 'zh'),
          ytChannelId: String(ch.youtube_channel_id || ''),
          tone: String(ch.tone || ''),
        });
        if (action === 'overwrite') channelsOverwritten++;
        else if (action === 'rename') channelsRenamed++;
        else channelsAdded++;
        channelTargetIdMap.set(id, targetId);
        if (Object.hasOwn(incomingMeta, id)) metaUpdates[targetId] = incomingMeta[id];
        if (Object.hasOwn(incomingTokens, id)) await writeChannelToken(targetId, incomingTokens[id]);
        const avEntry = incomingAvatars.get(id);
        const avTarget = avatarPath(targetId);
        if (avEntry && avTarget && (avEntry.uncompressedSize ?? avEntry.data.length) <= 1024 * 1024) {
          await fs.mkdir(path.dirname(avTarget), { recursive: true });
          if (zipReader) {
            await zipReader.extractEntryToFile(avEntry, avTarget);
          } else {
            await fs.writeFile(avTarget, avEntry.data);
          }
          avatarRefreshAttempts.delete(targetId);
        } else if (avTarget && incomingTokens[id] && !(await exists(avTarget))) {
          missingAvatars.push(targetId);
        }
      }

      if (Object.keys(metaUpdates).length) {
        await updateChannelMeta(meta => {
          for (const [id, value] of Object.entries(metaUpdates)) {
            meta[id] = value;
            stopChannelProxy(id);
          }
        });
      }

      for (const id of missingAvatars) refreshMissingAvatar(id);

      const allocRenamedFile = async (filePath) => {
        const parsed = path.parse(filePath);
        let n = 1;
        let candidate = path.join(parsed.dir, `${parsed.name}_import${parsed.ext}`);
        while (await exists(candidate)) {
          n++;
          candidate = path.join(parsed.dir, `${parsed.name}_import_${n}${parsed.ext}`);
        }
        return candidate;
      };

      for (const asset of incomingAssets) {
        const parsed = parseChannelAssetRel(asset.rel);
        let rel = asset.rel;
        let mode = 'add';
        if (parsed) {
          const chAction = channelActionMap.get(parsed.channelId);
          if (chAction === 'skip') { assetsSkipped++; continue; }
          if (chAction === 'rename') {
            const newId = channelTargetIdMap.get(parsed.channelId) || parsed.channelId;
            rel = `channels/${newId}/${parsed.subRel}`;
            mode = 'rename';
          } else if (chAction === 'overwrite') {
            mode = 'overwrite';
          }
        } else {
          mode = sharedDecision;
        }
        let target = path.resolve(assetsRoot, rel);
        if (!target.startsWith(path.resolve(assetsRoot) + path.sep)) continue;
        const existsLocally = await exists(target);
        if (existsLocally) {
          if (mode === 'overwrite') {
            assetsOverwritten++;
          } else if (mode === 'rename') {
            target = await allocRenamedFile(target);
            assetsRenamed++;
          } else {
            assetsSkipped++;
            continue;
          }
        } else {
          assetsAdded++;
        }
        await resolveAssetTreePath(path.relative(assetsRoot, path.dirname(target)).split(path.sep).join('/'), { create: true, fromBackup: true });
        if (zipReader) {
          await zipReader.extractEntryToFile(asset.entry, target);
        } else {
          const stat = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (stat?.isSymbolicLink()) throw invalidAssetPath();
          await fs.writeFile(target, asset.data);
        }
      }

      return {
        ok: true,
        summary: {
          keysAdded, keysOverwritten, keysRenamed, keysSkipped,
          channelsAdded, channelsOverwritten, channelsRenamed, channelsSkipped,
          assetsAdded, assetsOverwritten, assetsRenamed, assetsSkipped,
        },
      };
    } finally {
      if (zipReader) await zipReader.close().catch(() => {});
    }
  }

  async function exportYoutubeCredentials() {
    const list = await readAllPlatformKeys();
    const activeApiKey = list.find(k => k.platform === 'youtube' && k.kind === 'api_key' && k.active)
      || list.find(k => k.platform === 'youtube' && k.kind === 'api_key');
    const activeSecret = list.find(k => k.platform === 'youtube' && k.kind === 'oauth_json' && k.active)
      || list.find(k => k.platform === 'youtube' && k.kind === 'oauth_json');
    const apiKey = activeApiKey?.value ? activeApiKey.value.trim() : '';
    const oauthClient = activeSecret?.value ? parseOAuthClientConfig(activeSecret.value) : null;
    if (!apiKey && !oauthClient) {
      throw new Error('尚未配置 YouTube 凭据');
    }
    return {
      schema_version: 1,
      platform: 'youtube',
      ...(apiKey ? { api_key: apiKey } : {}),
      ...(oauthClient ? { oauth_client: oauthClient } : {}),
    };
  }

  async function getCredentialsStatus() {
    const list = await readAllPlatformKeys();
    const youtubeApiKeyConfigured = list.some(k => k.platform === 'youtube' && k.kind === 'api_key' && k.value);
    const youtubeClientSecretConfigured = list.some(k => k.platform === 'youtube' && k.kind === 'oauth_json' && k.value);
    return {
      youtubeApiKeyConfigured,
      youtubeClientSecretConfigured,
      keysDir,
      platformKeys: list.map(k => ({
        id: k.id,
        platform: k.platform || 'other',
        name: k.name || k.id,
        fileName: k.fileName || '',
        kind: k.kind || 'api_key',
        active: Boolean(k.active),
        configured: Boolean(k.value),
        preview: k.kind === 'oauth_json' ? extractClientSecretPreview(k.value) : maskSecret(k.value),
        updatedAt: k.updatedAt || null,
      })),
    };
  }

  async function saveCredentials({ youtubeApiKey, youtubeClientSecret }) {
    if (typeof youtubeApiKey === 'string' && youtubeApiKey.trim()) {
      await savePlatformKey({ platform: 'youtube', kind: 'api_key', name: 'YouTube Data API Key', value: youtubeApiKey.trim(), active: true });
    }
    if (typeof youtubeClientSecret === 'string' && youtubeClientSecret.trim()) {
      await savePlatformKey({ platform: 'youtube', kind: 'oauth_json', name: 'Google OAuth client_secret', value: youtubeClientSecret.trim(), active: true });
    }
    return getCredentialsStatus();
  }

  async function savePlatformKey({ id, platform = 'youtube', name = '', kind = 'api_key', value = '', fileName = '', active = true }) {
    const rawValue = String(value || '').trim();
    if (!rawValue) throw Object.assign(new Error('Key 或配置内容不能为空'), { status: 400 });

    // Support importing a standardized Schema v1 platform credentials JSON (e.g. youtube.json)
    // containing both api_key and/or oauth_client in one paste/drop.
    if (rawValue.startsWith('{') && !id) {
      try {
        const parsed = JSON.parse(rawValue);
        if (parsed && typeof parsed === 'object' && ('schema_version' in parsed || ('api_key' in parsed && 'oauth_client' in parsed))) {
          const targetPlatform = String(parsed.platform || platform || 'youtube').trim().toLowerCase();
          const baseName = String(name || fileName || `${targetPlatform}.json`).trim();
          let imported = false;
          if (typeof parsed.api_key === 'string' && parsed.api_key.trim()) {
            await savePlatformKey({
              platform: targetPlatform,
              kind: 'api_key',
              name: `${baseName} (API Key)`,
              fileName,
              value: parsed.api_key.trim(),
              active,
            });
            imported = true;
          }
          const oauthCfg = parseOAuthClientConfig(parsed);
          if (oauthCfg) {
            await savePlatformKey({
              platform: targetPlatform,
              kind: 'oauth_json',
              name: `${baseName} (OAuth Client)`,
              fileName,
              value: JSON.stringify(oauthCfg, null, 2),
              active,
            });
            imported = true;
          }
          if (imported) return getCredentialsStatus();
        }
      } catch {
        // fall through to normal validation
      }
    }

    const normPlatform = String(platform || 'other').trim().toLowerCase();
    const normKind = String(kind || 'api_key').trim();
    let storedValue = rawValue;
    if (normKind === 'oauth_json') {
      try {
        JSON.parse(rawValue);
      } catch {
        throw Object.assign(new Error('JSON 配置格式不合法'), { status: 400 });
      }
      const normalized = parseOAuthClientConfig(rawValue);
      if (normalized) {
        storedValue = JSON.stringify(normalized, null, 2);
      }
    }

    const list = await readAllPlatformKeys();
    const keyId = String(id || '').trim() || `${normPlatform}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const hasSameGroup = list.some(k => k.platform === normPlatform && k.kind === normKind && k.id !== keyId);
    const shouldActivate = Boolean(active) || !hasSameGroup;

    if (shouldActivate) {
      for (const k of list) {
        if (k.platform === normPlatform && k.kind === normKind) k.active = false;
      }
    }

    const entry = {
      id: keyId,
      platform: normPlatform,
      name: String(name || fileName || `${normPlatform} ${normKind}`).trim(),
      fileName: String(fileName || '').trim(),
      kind: normKind,
      value: storedValue,
      active: shouldActivate,
      updatedAt: Date.now(),
    };
    const idx = list.findIndex(k => k.id === keyId);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    await writeAllPlatformKeys(list);
    if (normPlatform === 'youtube') await syncActiveYoutubeFiles(list);
    return getCredentialsStatus();
  }

  async function activatePlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const target = list.find(k => k.id === id);
    if (!target) throw Object.assign(new Error('未找到对应的平台 Key'), { status: 404 });
    for (const k of list) {
      if (k.platform === target.platform && k.kind === target.kind) {
        k.active = k.id === id;
      }
    }
    await writeAllPlatformKeys(list);
    if (target.platform === 'youtube') await syncActiveYoutubeFiles(list);
    return getCredentialsStatus();
  }

  async function deletePlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const target = list.find(k => k.id === id);
    const next = list.filter(k => k.id !== id);
    if (target?.active) {
      const replacement = next.find(k => k.platform === target.platform && k.kind === target.kind);
      if (replacement) replacement.active = true;
    }
    await writeAllPlatformKeys(next);
    if (!target || target.platform === 'youtube') await syncActiveYoutubeFiles(next);
    return getCredentialsStatus();
  }

  async function revealPlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const found = list.find(k => k.id === id);
    if (!found) throw Object.assign(new Error('未找到对应的平台 Key'), { status: 404 });
    return { id, value: found.value || '' };
  }

  async function hasChannelToken(channelId, platform = 'youtube') {
    if (await exists(path.join(tokensDir, platform, `${channelId}.json`))) return true;
    return exists(path.join(tokensDir, `${channelId}.json`));
  }

  function serializeAuthJob(job) {
    if (!job) return null;
    return {
      status: job.status,
      authUrl: job.status === 'pending' ? (job.authUrl || '') : '',
      error: job.error || '',
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || null,
    };
  }

  let cachedManifest = null;

  const avatarPath = id => /^[A-Za-z0-9_-]+$/.test(id) ? path.join(dataDir, 'avatars', id) : '';
  const avatarRefreshAttempts = new Map();

  function refreshMissingAvatar(id) {
    if (Date.now() - (avatarRefreshAttempts.get(id) ?? 0) < SYNC_MAX_AGE_S * 1000) return;
    avatarRefreshAttempts.set(id, Date.now());
    void runBridge(['channel', 'verify', '--avatar-only', '--', id], { channelId: id, timeout: 30000 }).catch(() => {});
  }

  async function avatarUrl(id) {
    try {
      const file = await fs.stat(avatarPath(id));
      return file.isFile() ? `/api/channels/${encodeURIComponent(id)}/avatar?v=${file.mtimeMs}` : '';
    } catch {
      return '';
    }
  }

  async function getAvatar(id) {
    const missing = () => Object.assign(new Error('头像不存在'), { status: 404 });
    let data;
    try {
      const filePath = avatarPath(id);
      const file = await fs.stat(filePath);
      if (!file.isFile() || file.size > 1024 * 1024) throw missing();
      data = await fs.readFile(filePath);
    } catch {
      throw missing();
    }
    const mime = data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
      : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
        : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : '';
    if (!mime) throw missing();
    return { data, mime };
  }

  async function getStatus() {
    const wheel = await findBundledWheel();
    const credentials = await getCredentialsStatus();
    let manifest = wheel && cachedManifest?.stamp === wheel.stamp ? cachedManifest.manifest : null;
    let channels = [];
    let installError = '';
    try {
      const [nextManifest, rawChannels] = await Promise.all([
        manifest ? Promise.resolve(manifest) : runBridge(['manifest']),
        runBridge(['channel', 'list']),
      ]);
      if (nextManifest) {
        cachedManifest = { stamp: wheel.stamp, manifest: nextManifest };
        manifest = nextManifest;
      }
      const channelMeta = await readChannelMeta();
      channels = await Promise.all((rawChannels || []).map(async ch => {
        const id = ch.channel_id || ch.id || '';
        const authorized = id && ch.status === 'active' ? await hasChannelToken(id) : false;
        const avatar = await avatarUrl(id);
        if (authorized && !avatar) refreshMissingAvatar(id);
        return {
          ...ch,
          channel_id: id,
          platform: 'youtube',
          authorized,
          avatar,
          proxy: id ? sanitizeProxyForUi(channelMeta[id]?.proxy) : null,
          playlists: id && Array.isArray(channelMeta[id]?.playlists) ? channelMeta[id].playlists : [],
          playlistsUpdatedAt: id ? (channelMeta[id]?.playlistsUpdatedAt || null) : null,
          authJob: id ? serializeAuthJob(authJobs.get(id)) : null,
        };
      }));
    } catch (error) {
      installError = error.message || String(error);
    }
    return {
      wheelName: wheel?.name || '',
      manifest,
      installError,
      platforms: manifest?.platforms || ['youtube'],
      credentials,
      channels,
    };
  }

  async function addChannel({ channelId = randomUUID(), name, ytChannelId = '', language = 'zh', tone = '' }) {
    const id = String(channelId || '').trim();
    const displayName = String(name || '').trim();
    if (!id) throw Object.assign(new Error('频道标识 (channel_id) 不能为空'), { status: 400 });
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw Object.assign(new Error('频道标识仅支持字母、数字、下划线和连字符'), { status: 400 });
    }
    if (!displayName) throw Object.assign(new Error('频道名称不能为空'), { status: 400 });
    const args = ['channel', 'add', id, '--name', displayName, '--language', language || 'zh'];
    if (ytChannelId.trim()) args.push('--yt-channel-id', ytChannelId.trim());
    if (tone.trim()) args.push('--tone', tone.trim());
    const data = await runBridge(args);
    return {
      ...data,
      platform: 'youtube',
      authorized: await hasChannelToken(id),
    };
  }

  async function deleteChannel(channelId) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    cancelAuth(id);
    const res = await runBridge(['channel', 'archive', '--', id]);
    stopChannelProxy(id);
    return { channelId: id, ...res };
  }

  function confirmationArg(value) {
    if (!value) return [];
    if (!/^[a-f0-9]{64}$/.test(value)) throw Object.assign(new Error('清理确认值无效'), { status: 400 });
    return [`--apply=${value}`];
  }

  async function purgeChannel(id, confirmation) {
    const res = await runBridge(['channel', 'purge', ...confirmationArg(confirmation), '--', id]);
    if (confirmation) {
      await updateChannelMeta(meta => { delete meta[id]; });
      avatarRefreshAttempts.delete(id);
    }
    return res;
  }

  function auditAssets() {
    return runBridge(['asset', 'audit']);
  }

  function renameChannel(id, name) {
    const displayName = typeof name === 'string' ? name.trim() : '';
    if (!displayName) throw Object.assign(new Error('频道名称不能为空'), { status: 400 });
    return runBridge(['channel', 'rename', `--name=${displayName}`, '--', id]);
  }

  function verifyChannel(id, { syncName = false } = {}) {
    return runBridge(['channel', 'verify', ...(syncName ? ['--sync-name'] : []), '--', id], { channelId: id });
  }

  function transferAssets(id, { target = '', shared = false } = {}) {
    if (typeof target !== 'string' || typeof shared !== 'boolean' || (target && shared)) {
      throw Object.assign(new Error('素材归属无效'), { status: 400 });
    }
    return runBridge(['asset', 'transfer', ...(target ? [`--to=${target}`] : shared ? ['--shared'] : []), '--', id]);
  }

  function collectAssets(confirmation) {
    return runBridge(['asset', 'gc', ...confirmationArg(confirmation)]);
  }

  async function syncChannel(channelId, { maxResults = 50 } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const limit = Math.max(1, Math.min(200, Number(maxResults) || 50));
    const res = await runBridge(['memory', 'sync', id, '--max-results', String(limit)], { timeout: 120000, channelId: id });
    await listPlaylists(id, { refresh: true }).catch(() => {});
    // Not awaited: reach reports can take minutes, and unauthorized channels have none.
    syncMetrics(id, 600).catch(error => console.warn(`频道 ${id} 数据回流失败: ${error.message}`));
    return res;
  }

  // Background refresh: at most once a day per channel. The age is checked here
  // first so that a fresh channel starts neither its proxy nor a network call.
  const SYNC_MAX_AGE_S = 24 * 60 * 60;
  const isStale = timestamp => (Date.now() - (Date.parse(timestamp) || 0)) / 1000 >= SYNC_MAX_AGE_S;

  const metricsInFlight = new Map();
  function syncMetric(action, channelId, maxAge) {
    const key = JSON.stringify([action, channelId]);
    const current = metricsInFlight.get(key);
    if (current) {
      if (current.maxAge <= maxAge) return current.task;
      return current.task.then(result => result?.skipped ? syncMetric(action, channelId, maxAge) : result);
    }
    const playback = action === 'sync';
    const args = playback ? ['--start-date', '2020-01-01'] : [];
    const task = runBridge(['analytics', action, channelId, ...args, '--max-age', String(maxAge)],
      { timeout: playback ? 120000 : 300000, channelId })
      .finally(() => metricsInFlight.delete(key));
    metricsInFlight.set(key, { maxAge, task });
    return task;
  }

  async function syncMetrics(channelId, maxAge, { playback = true, reach = true } = {}) {
    const errors = [];
    if (playback) await syncMetric('sync', channelId, maxAge).catch(error => errors.push(error));
    if (reach) await syncMetric('sync-reach', channelId, maxAge).catch(error => errors.push(error));
    if (errors.length) throw new Error(errors.map(error => error.message).join('；'));
  }

  async function syncStaleChannels() {
    // Never install the bridge just to sync in the background.
    if (!(await exists(venvBin(venvDir, 'channel-bridge')))) return;
    for (const channel of await runBridge(['channel', 'list'])) {
      if (channel.status !== 'active') continue;
      const warn = what => error => console.warn(`频道 ${channel.id} 定期${what}失败: ${error.message}`);
      if (channel.youtube_channel_id && isStale(channel.last_synced_at)) {
        await runBridge(['memory', 'sync', channel.id, '--max-age', String(SYNC_MAX_AGE_S)], { timeout: 120000, channelId: channel.id })
          .catch(warn('同步'));
      }
      if (channel.oauth_token_path) {
        if (Date.now() - (avatarRefreshAttempts.get(channel.id) ?? 0) >= SYNC_MAX_AGE_S * 1000
            && !(await avatarUrl(channel.id))) {
          avatarRefreshAttempts.set(channel.id, Date.now());
          await runBridge(['channel', 'verify', '--avatar-only', '--', channel.id],
            { channelId: channel.id, timeout: 30000 }).catch(warn('头像获取'));
        }
        const playback = isStale(channel.last_metrics_at);
        const reach = isStale(channel.last_reach_at);
        if (playback || reach) await syncMetrics(channel.id, SYNC_MAX_AGE_S, { playback, reach }).catch(warn('数据回流'));
      }
    }
  }
  // Hourly wake-up; the first one waits so it never competes with app startup.
  let backgroundSyncInFlight;
  function backgroundSync() {
    backgroundSyncInFlight ??= syncStaleChannels()
      .catch(error => console.warn(`频道定期同步失败: ${error.message}`))
      .finally(() => { backgroundSyncInFlight = null; });
  }
  if (background) {
    ensureHostEntry(DATA);
    setTimeout(backgroundSync, 2 * 60 * 1000).unref();
    setInterval(backgroundSync, 60 * 60 * 1000).unref();
  }

  async function listEpisodes(channelId, { limit = 30 } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const count = Math.max(1, Math.min(200, Number(limit) || 30));
    return runBridge(['memory', 'list', id, '--limit', String(count)]);
  }

  async function startAuth(channelId) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const existing = authJobs.get(id);
    if (existing?.child && existing.status === 'pending') {
      try { existing.child.kill(); } catch {}
    }

    const bin = await ensureInstalled();
    const proxy = await getChannelProxy(id);
    const localProxyUrl = await ensureChannelProxyUrl(id, proxy);
    const child = spawn(bin, ['--envelope', '--stream-events', 'auth', id, '--no-browser'], {
      env: bridgeEnv(localProxyUrl, id),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const job = {
      status: 'pending',
      authUrl: '',
      error: '',
      child,
      startedAt: Date.now(),
      finishedAt: null,
    };
    authJobs.set(id, job);

    return new Promise((resolve, reject) => {
      let settled = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        resolve({ channelId: id, ...serializeAuthJob(job) });
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed);
            if (msg.event === 'auth_url' && msg.url) {
              job.authUrl = msg.url;
              finishResolve();
            } else if ('ok' in msg && !msg.ok) {
              job.error = msg.error?.message || '授权失败';
            }
          } catch {
            // ignore partial JSON
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        job.status = 'error';
        job.error = err.message || String(err);
        job.finishedAt = Date.now();
        job.child = null;
        finishReject(Object.assign(new Error(job.error), { status: 500 }));
      });

      child.on('close', (code) => {
        job.child = null;
        job.finishedAt = Date.now();
        if (stdoutBuf.trim()) {
          try {
            const msg = JSON.parse(stdoutBuf.trim());
            if (msg && 'ok' in msg && !msg.ok) {
              job.error = msg.error?.message || job.error;
            }
          } catch {}
        }
        if (code === 0) {
          job.status = 'done';
          finishResolve();
        } else {
          if (job.status !== 'cancelled') {
            job.status = 'error';
            job.error = job.error || stderrBuf.trim() || `授权进程退出 (code ${code})`;
          }
          finishReject(Object.assign(new Error(job.error || '授权失败'), { status: 400 }));
        }
      });

      setTimeout(() => {
        if (!settled && job.status === 'pending') {
          finishResolve();
        }
      }, 4000);
    });
  }

  async function getAuthStatus(channelId) {
    const id = String(channelId || '').trim();
    const job = authJobs.get(id);
    return {
      channelId: id,
      authorized: await hasChannelToken(id),
      authJob: serializeAuthJob(job),
    };
  }

  function cancelAuth(channelId) {
    const id = String(channelId || '').trim();
    const job = authJobs.get(id);
    if (job?.child) {
      job.status = 'cancelled';
      job.error = '已取消授权';
      job.finishedAt = Date.now();
      try { job.child.kill(); } catch {}
      job.child = null;
    }
    return { channelId: id, ok: true };
  }

  async function saveChannelPlaylistsCache(channelId, playlists) {
    const cid = String(channelId || '').trim();
    if (!cid) return;
    await updateChannelMeta(meta => {
      meta[cid] = {
        ...meta[cid],
        playlists: Array.isArray(playlists) ? playlists : [],
        playlistsUpdatedAt: Date.now(),
      };
    });
  }

  async function listPlaylists(channelId, { refresh = false } = {}) {
    const cid = String(channelId || '').trim();
    if (!cid) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    if (!refresh) {
      const meta = await readChannelMeta();
      if (Array.isArray(meta[cid]?.playlists)) {
        return {
          channel_id: cid,
          playlists: meta[cid].playlists,
          cached: true,
          updatedAt: meta[cid].playlistsUpdatedAt || null,
        };
      }
    }
    const res = await runBridge(['playlist', 'list', cid], { channelId: cid, timeout: 60000 });
    const list = Array.isArray(res?.playlists) ? res.playlists : [];
    await saveChannelPlaylistsCache(cid, list);
    return { ...res, playlists: list, cached: false, updatedAt: Date.now() };
  }

  async function createPlaylist(channelId, { title, description = '', privacy = 'public' } = {}) {
    const cid = String(channelId || '').trim();
    const t = String(title || '').trim();
    if (!cid || !t) throw Object.assign(new Error('请填写播放列表标题'), { status: 400 });
    const args = ['playlist', 'create', cid, '--title', t, '--privacy', String(privacy || 'public')];
    if (String(description || '').trim()) args.push('--description', String(description).trim());
    const res = await runBridge(args, { channelId: cid, timeout: 60000 });
    await listPlaylists(cid, { refresh: true }).catch(() => {});
    return res;
  }

  async function deletePlaylist(channelId, playlistId) {
    const cid = String(channelId || '').trim();
    const pid = String(playlistId || '').trim();
    if (!cid || !pid) throw Object.assign(new Error('缺少播放列表 ID'), { status: 400 });
    const res = await runBridge(['playlist', 'delete', cid, pid], { channelId: cid, timeout: 60000 });
    await listPlaylists(cid, { refresh: true }).catch(() => {});
    return res;
  }

  const assetPathCache = new Map();

  const ASSET_MIME_MAP = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.flac': 'audio/flac',
    '.aac': 'audio/aac',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.yaml': 'text/plain; charset=utf-8',
    '.yml': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.sh': 'text/plain; charset=utf-8',
    '.js': 'text/plain; charset=utf-8',
    '.mjs': 'text/plain; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.css': 'text/plain; charset=utf-8',
    '.html': 'text/plain; charset=utf-8',
  };

  const ASSET_TREE_IGNORED = new Set(['node_modules', '__pycache__', 'Thumbs.db', 'venv']);
  const visibleAssetName = name => !name.startsWith('.') && !ASSET_TREE_IGNORED.has(name);
  const invalidAssetPath = () => Object.assign(new Error('非法素材路径'), { status: 400 });

  async function resolveAssetTreePath(relPath = '', { create = false, fromBackup = false } = {}) {
    if (typeof relPath !== 'string') throw invalidAssetPath();
    const parts = relPath ? relPath.split('/') : [];
    if (parts.some(part => !part || (!fromBackup && (!visibleAssetName(part) || /[. ]$/.test(part))) || part === '.' || part === '..' || /[\\:\x00]/.test(part))) {
      throw invalidAssetPath();
    }
    let target = path.resolve(dataDir, 'assets');
    // Check each component before descending, including Windows directory junctions.
    for (const part of ['', ...parts]) {
      target = path.join(target, part);
      if (create) await fs.mkdir(target).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink()) throw invalidAssetPath();
      if (create && !stat.isDirectory()) throw invalidAssetPath();
    }
    return target;
  }

  async function listAssetTree({ scope = '', channel = '', maxDepth = 6 } = {}) {
    await fs.mkdir(dataDir, { recursive: true });
    const assetsDir = await resolveAssetTreePath('', { create: true });
    const safeDepth = Math.max(1, Math.min(8, Number(maxDepth) || 6));
    const stats = { dirCount: 0, fileCount: 0, truncated: false };
    const limit = 2000;
    const atLimit = () => stats.dirCount + stats.fileCount >= limit;

    async function readEntries(target) {
      const entries = await fs.readdir(target, { withFileTypes: true });
      return entries.filter(entry => visibleAssetName(entry.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'));
    }

    async function scan(dir, depth, exclude = new Set()) {
      const nodes = [];
      for (const entry of await readEntries(dir)) {
        if (exclude.has(entry.name) || entry.isSymbolicLink()) continue;
        if (atLimit()) { stats.truncated = true; break; }
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(assetsDir, fullPath).split(path.sep).join('/');
        const stat = await fs.lstat(fullPath).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (stat?.isDirectory()) {
          stats.dirCount++;
          const truncated = depth >= safeDepth;
          stats.truncated ||= truncated;
          nodes.push({ name: entry.name, relPath, type: 'dir', truncated,
            children: truncated ? [] : await scan(fullPath, depth + 1) });
        } else if (stat?.isFile()) {
          stats.fileCount++;
          const ext = path.extname(entry.name).toLowerCase();
          nodes.push({ name: entry.name, relPath, type: 'file', size: stat.size, mtimeMs: stat.mtimeMs,
            ext, mime: ASSET_MIME_MAP[ext] || 'application/octet-stream' });
        }
      }
      return nodes;
    }

    const roots = [];
    async function addRoot(label, relPath, scope, channelId) {
      let exists = false;
      let children = [];
      try {
        const target = await resolveAssetTreePath(relPath);
        exists = (await fs.lstat(target)).isDirectory();
        if (exists) children = await scan(target, 1);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      roots.push({ label, scope, channelId, relPath, exists, children });
    }

    const channelId = channel || (scope.startsWith('channel:') ? scope.slice(8) : '');
    if (channelId && !/^[A-Za-z0-9_-]+$/.test(channelId)) throw invalidAssetPath();
    if (scope === 'shared') {
      await addRoot('共享目录', 'shared', 'shared');
    } else if (channelId) {
      await addRoot(`频道目录 (${channelId})`, `channels/${channelId}`, `channel:${channelId}`, channelId);
    } else {
      await addRoot('共享目录', 'shared', 'shared');
      let channelEntries = [];
      try {
        channelEntries = await readEntries(await resolveAssetTreePath('channels'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      for (const entry of channelEntries) {
        if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue;
        if (atLimit() || roots.length >= limit) { stats.truncated = true; break; }
        await addRoot(`频道目录 (${entry.name})`, `channels/${entry.name}`, `channel:${entry.name}`, entry.name);
      }
      const children = await scan(assetsDir, 1, new Set(['shared', 'channels']));
      if (children.length) roots.push({ label: '其他素材目录', scope: 'other', relPath: '', exists: true, children });
    }
    return { ok: true, assetsDir, roots, ...stats };
  }

  async function getAssetTreeFile(relPath) {
    let target, stat;
    try {
      target = await resolveAssetTreePath(relPath);
      stat = await fs.lstat(target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw Object.assign(new Error('文件不存在'), { status: 404 });
    }
    if (!stat.isFile()) throw Object.assign(new Error('目标不是文件'), { status: 400 });
    const ext = path.extname(target).toLowerCase();
    const mime = ASSET_MIME_MAP[ext] || 'application/octet-stream';
    return { filePath: target, size: stat.size, mime };
  }

  async function listAssets({ channel = '', category = '', scope = '', tag = '', noShared = false, resolveOverrides = false } = {}) {
    const args = ['asset', 'list'];
    if (channel) args.push('--channel', String(channel));
    if (category) args.push('--category', String(category));
    if (scope) args.push('--scope', String(scope));
    if (tag) args.push('--tag', String(tag));
    if (noShared) args.push('--no-shared');
    if (resolveOverrides) args.push('--resolve-overrides');
    const res = await runBridge(args, { timeout: 30000 });
    if (Array.isArray(res?.assets)) {
      for (const a of res.assets) {
        if (a?.id && a?.path) assetPathCache.set(String(a.id), String(a.path));
      }
    }
    return res;
  }

  async function getAssetFile(assetId) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    let filePath = assetPathCache.get(aid);
    if (!filePath) {
      await listAssets({});
      filePath = assetPathCache.get(aid);
    }
    if (!filePath) throw Object.assign(new Error('素材不存在'), { status: 404 });
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      throw Object.assign(new Error('素材文件不存在'), { status: 404 });
    }
    if (!stat.isFile()) throw Object.assign(new Error('素材路径不是文件'), { status: 404 });
    const ext = path.extname(filePath).toLowerCase();
    const mime = ASSET_MIME_MAP[ext] || 'application/octet-stream';
    return { filePath, size: stat.size, mime };
  }

  async function addAsset({ path: assetPath, name = '', category = 'auto', scope = 'shared', channel = '', roleKey = '', tags = '', notes = '', copy = true, autoClassify = false } = {}) {
    const p = String(assetPath || '').trim();
    if (!p) throw Object.assign(new Error('请输入素材路径'), { status: 400 });
    const cat = String(category || 'auto').trim() || 'auto';
    const args = ['asset', 'add', '--path', p, '--category', cat];
    if (autoClassify || cat === 'auto') args.push('--auto-classify');
    if (String(name || '').trim()) args.push('--name', String(name).trim());
    if (String(channel || '').trim()) args.push('--channel', String(channel).trim());
    else if (String(scope || '').trim()) args.push('--scope', String(scope).trim());
    if (String(roleKey || '').trim()) args.push('--role-key', String(roleKey).trim());
    if (String(tags || '').trim()) args.push('--tags', String(tags).trim());
    if (String(notes || '').trim()) args.push('--notes', String(notes).trim());
    if (copy) args.push('--copy');
    return await runBridge(args, { timeout: 60000 });
  }

  async function importUploadedAsset({ fileName = 'asset.bin', buffer, category = 'auto', scope = 'shared', channel = '', roleKey = '', notes = '' } = {}) {
    if (!buffer || !buffer.length) throw Object.assign(new Error('上传文件内容为空'), { status: 400 });
    const safeName = path.basename(String(fileName || 'asset.bin')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'asset.bin';
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-cb-asset-'));
    const tmpFile = path.join(tmpDir, safeName);
    try {
      await fs.writeFile(tmpFile, buffer);
      return await addAsset({
        path: tmpFile,
        name: safeName,
        category: category || 'auto',
        scope,
        channel,
        roleKey,
        notes,
        copy: true,
        autoClassify: !category || category === 'auto',
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function updateAsset(assetId, { category, name, scope, channel, roleKey, notes } = {}) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    const args = ['asset', 'update', aid];
    if (category !== undefined && String(category).trim()) args.push('--category', String(category).trim());
    if (name !== undefined && String(name).trim()) args.push('--name', String(name).trim());
    if (channel !== undefined && String(channel).trim()) args.push('--channel', String(channel).trim());
    else if (scope !== undefined && String(scope).trim()) args.push('--scope', String(scope).trim());
    if (roleKey !== undefined) args.push('--role-key', String(roleKey).trim());
    if (notes !== undefined) args.push('--notes', String(notes).trim());
    return await runBridge(args, { timeout: 30000 });
  }

  async function deleteAsset(assetId, { deleteFile = true } = {}) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    const args = ['asset', 'delete', aid];
    if (deleteFile) args.push('--delete-file');
    return await runBridge(args, { timeout: 30000 });
  }

  async function openAssetsDir(relPath = '') {
    await fs.mkdir(dataDir, { recursive: true });
    const target = await resolveAssetTreePath(relPath, { create: true });
    await openInFileManager(target, { cwd: homeDir });
    return { ok: true, path: target };
  }

  return {
    runCli,
    getStatus,
    saveCredentials,
    savePlatformKey,
    activatePlatformKey,
    deletePlatformKey,
    revealPlatformKey,
    exportYoutubeCredentials,
    exportChannelBundle,
    importChannelBundle,
    saveChannelProxy,
    addChannel,
    renameChannel,
    deleteChannel,
    syncChannel,
    listEpisodes,
    startAuth,
    getAuthStatus,
    cancelAuth,
    listPlaylists,
    createPlaylist,
    deletePlaylist,
    listAssets,
    getAssetFile,
    listAssetTree,
    getAssetTreeFile,
    addAsset,
    importUploadedAsset,
    updateAsset,
    deleteAsset,
    openAssetsDir,
    purgeChannel,
    auditAssets,
    verifyChannel,
    getAvatar,
    transferAssets,
    collectAssets,
  };
}
