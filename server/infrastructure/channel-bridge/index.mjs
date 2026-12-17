import { createChannelAssets } from './assets.mjs';
import { createChannelAuth } from './auth.mjs';
import { createChannelSync } from './sync.mjs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { ensureHostEntry } from './entry.mjs';
import { normalizeDirectory } from '../files/paths.mjs';
import { waitForPort } from '../network/proxy.mjs';
import { parseChannelProxy } from '../../../shared/policies/proxy-config.js';
import { createChannelBundleService } from './bundle.mjs';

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

  const auth = createChannelAuth({ onAuthorized: id => channelSync.authorized(id), ensureInstalled, getChannelProxy, ensureChannelProxyUrl, bridgeEnv, hasChannelToken });
  const assets = createChannelAssets({ dataDir, homeDir, runBridge });
  let installPromise = null;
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

  async function runBridge(args, { timeout = 60000, channelId = '', confirmed = true, replyWrite = false } = {}) {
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
              if (e.code === 'REPLY_UNCONFIRMED') e.status = 409;
              else e.status = (e.code === 'AUTH_REQUIRED' || e.code === 'CREDENTIALS_MISSING') ? 400 : 500;
              return reject(e);
            }
          } catch {
            // fall through
          }
        }
        if (replyWrite) {
          return reject(Object.assign(new Error('回复发送结果待核实，请先查看该评论的回复'), { code: 'REPLY_UNCONFIRMED', status: 409 }));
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

  async function saveChannelVoice(channelId, { provider = 'fish-audio', referenceId, voiceId, model, clear = false } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const cleanProvider = String(provider || 'fish-audio').trim().toLowerCase() === 'elevenlabs' ? 'elevenlabs' : 'fish-audio';
    const ref = String(voiceId || referenceId || '').trim();
    const defaultModel = cleanProvider === 'elevenlabs' ? 'eleven_multilingual_v2' : 's1';
    const cleanModel = String(model || defaultModel).trim() || defaultModel;
    if (!clear && !ref) {
      throw Object.assign(new Error(cleanProvider === 'elevenlabs' ? '请填写 ElevenLabs 音色 ID（voice_id）' : '请填写 Fish Audio 音色 ID（reference_id）'), { status: 400 });
    }
    const voice = await updateChannelMeta(meta => {
      if (clear) {
        if (meta[id]) delete meta[id].voice;
      } else {
        meta[id] = {
          ...meta[id],
          voice: cleanProvider === 'elevenlabs'
            ? { provider: 'elevenlabs', voiceId: ref, referenceId: ref, model: cleanModel }
            : { provider: 'fish-audio', referenceId: ref, model: cleanModel },
        };
      }
      return meta[id]?.voice || null;
    });
    return { channelId: id, voice };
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

  const { exportChannelBundle, importChannelBundle } = createChannelBundleService({
    dataDir,
    ensureDirs,
    exists,
    readAllPlatformKeys,
    writeAllPlatformKeys,
    syncActiveYoutubeFiles,
    readChannelMeta,
    updateChannelMeta,
    stopChannelProxy,
    runBridge,
    readChannelToken,
    writeChannelToken,
    addChannel: (...args) => addChannel(...args),
    avatarPath: id => avatarPath(id),
    clearAvatarAttempt: id => channelSync.forget(id),
    refreshMissingAvatar: id => refreshMissingAvatar(id),
    resolveAssetTreePath: assets.resolveAssetTreePath,
    invalidAssetPath: () => invalidAssetPath(),
  });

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

  let cachedManifest = null;

  const avatarPath = id => /^[A-Za-z0-9_-]+$/.test(id) ? path.join(dataDir, 'avatars', id) : '';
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
        return {
          ...ch,
          channel_id: id,
          platform: 'youtube',
          authorized,
          avatar,
          proxy: id ? sanitizeProxyForUi(channelMeta[id]?.proxy) : null,
          voice: id ? (channelMeta[id]?.voice || null) : null,
          authJob: id ? auth.status(id) : null,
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
    auth.cancelAuth(id);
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
      channelSync.forget(id);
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

  if (background) ensureHostEntry(DATA);
  const channelSync = createChannelSync({
    runBridge, avatarUrl, background,
    installed: () => exists(venvBin(venvDir, 'channel-bridge')),
  });

  function listVideoComments(channelId, targetId, { replies = false, pageToken = '' } = {}) {
    return runBridge(['comments', replies ? 'replies' : 'list', `--page-token=${pageToken}`, '--', channelId, targetId], { channelId });
  }

  function replyToVideoComment(channelId, parentId, text) {
    return runBridge(['comments', 'reply', `--text=${text}`, '--', channelId, parentId], { channelId, replyWrite: true });
  }

  async function listEpisodes(channelId, { limit = 30, offset = 0 } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const count = Math.max(1, Math.min(200, Math.trunc(Number(limit)) || 30));
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    return runBridge(['memory', 'list', '--limit', String(count), '--offset', String(start), '--', id]);
  }

  async function listPlaylists(channelId, { refresh = false } = {}) {
    const cid = String(channelId || '').trim();
    if (!cid) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const args = ['playlist', 'list', cid];
    if (refresh) args.push('--refresh');
    return runBridge(args, { channelId: cid, timeout: 60000 });
  }

  // Queue time is unbounded. The bridge applies its own HTTP timeouts after admission.
  async function createPlaylist(channelId, { title, description = '', privacy = 'public' } = {}) {
    const cid = String(channelId || '').trim();
    const t = String(title || '').trim();
    if (!cid || !t) throw Object.assign(new Error('请填写播放列表标题'), { status: 400 });
    const args = ['playlist', 'create', cid, '--title', t, '--privacy', String(privacy || 'public')];
    if (String(description || '').trim()) args.push('--description', String(description).trim());
    const res = await runBridge(args, { channelId: cid, timeout: 0 });
    return res;
  }

  async function deletePlaylist(channelId, playlistId) {
    const cid = String(channelId || '').trim();
    const pid = String(playlistId || '').trim();
    if (!cid || !pid) throw Object.assign(new Error('缺少播放列表 ID'), { status: 400 });
    const res = await runBridge(['playlist', 'delete', cid, pid], { channelId: cid, timeout: 0 });
    return res;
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
    saveChannelVoice,
    addChannel,
    renameChannel,
    deleteChannel,
    syncChannel: channelSync.syncChannel,
    listEpisodes,
    listVideoComments,
    replyToVideoComment,
    startAuth: auth.startAuth,
    getAuthStatus: auth.getAuthStatus,
    cancelAuth: auth.cancelAuth,
    listPlaylists,
    createPlaylist,
    deletePlaylist,
    ...assets.api,
    purgeChannel,
    auditAssets,
    verifyChannel,
    getAvatar,
    transferAssets,
    collectAssets,
  };
}
