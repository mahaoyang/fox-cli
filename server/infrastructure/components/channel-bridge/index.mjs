import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { normalizeDirectory } from '../../files/paths.mjs';
import { createChannelAssets } from './assets.mjs';
import { createChannelAuth } from './auth.mjs';
import { createChannelBundleService } from './bundle.mjs';
import { createChannelCredentials } from './credentials.mjs';
import { ensureHostEntry } from './entry.mjs';
import { createWheelRuntime } from '../shared/python-venv.mjs';
import { createChannelMeta } from './meta.mjs';
import { createChannelProxies, sanitizeProxyForUi } from './proxy.mjs';
import { createChannelSync } from './sync.mjs';

export function createChannelBridgeService({ ROOT, DATA, runtimes = null, background = true }) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const dataDir = normalizeDirectory(process.env.CHANNEL_BRIDGE_DATA_DIR?.trim() || path.join(homeDir, 'data'));
  const keysDir = path.join(homeDir, 'keys');
  const tokensDir = path.join(keysDir, 'tokens');

  const { findWheel, ensureInstalled, installed } = createWheelRuntime({
    wheelDir: path.join(ROOT, 'vendor', 'channel-bridge'), venvDir: path.join(homeDir, 'venv'),
    command: 'channel-bridge', pipArgs: ['--index-strategy', 'unsafe-best-match'],
  });
  const { readChannelMeta, updateChannelMeta, saveChannelVoice } = createChannelMeta({ homeDir, ensureDirs });
  const { getChannelProxy, ensureChannelProxyUrl, saveChannelProxy, stopChannelProxy } = createChannelProxies({ homeDir, runtimes, readChannelMeta, updateChannelMeta });
  const credentials = createChannelCredentials({ keysDir, tokensDir, ensureDirs });
  const { hasChannelToken } = credentials;
  const auth = createChannelAuth({ onAuthorized: id => channelSync.authorized(id), ensureInstalled, getChannelProxy, ensureChannelProxyUrl, bridgeEnv, hasChannelToken });
  const assets = createChannelAssets({ dataDir, runBridge });

  async function ensureDirs() {
    await fs.mkdir(keysDir, { recursive: true });
    await fs.mkdir(tokensDir, { recursive: true });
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
    if (!(await installed())) {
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
              if (['REPLY_UNCONFIRMED', 'EDIT_CONFLICT', 'EDIT_UNCONFIRMED'].includes(e.code)) e.status = 409;
              else e.status = ['AUTH_REQUIRED', 'CREDENTIALS_MISSING', 'INVALID_ARGS'].includes(e.code) ? 400 : 500;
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

  const { exportChannelBundle, importChannelBundle } = createChannelBundleService({
    dataDir,
    ensureDirs,
    ...credentials,
    readChannelMeta,
    updateChannelMeta,
    stopChannelProxy,
    runBridge,
    addChannel: (...args) => addChannel(...args),
    avatarPath: id => avatarPath(id),
    clearAvatarAttempt: id => channelSync.forget(id),
    refreshMissingAvatar: id => channelSync.refreshAvatar(id),
    resolveAssetTreePath: assets.resolveAssetTreePath,
    invalidAssetPath: assets.invalidAssetPath,
  });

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
    const wheel = await findWheel();
    const credentialStatus = await credentials.getCredentialsStatus();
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
      credentials: credentialStatus,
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

  function verifyChannel(id) {
    return runBridge(['channel', 'verify', '--', id], { channelId: id });
  }

  // The name decides the outcome; a picture that could not be fetched is reported without undoing it.
  async function syncChannelProfile(id) {
    const result = await runBridge(['channel', 'verify', '--sync-name', '--', id], { channelId: id });
    if (result?.status !== 'active') return result;
    return { ...result, avatarSynced: await channelSync.syncAvatar(id) };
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
    installed,
  });

  function listVideoComments(channelId, targetId, { replies = false, pageToken = '' } = {}) {
    return runBridge(['comments', replies ? 'replies' : 'list', `--page-token=${pageToken}`, '--', channelId, targetId], { channelId });
  }

  function replyToVideoComment(channelId, parentId, text) {
    return runBridge(['comments', 'reply', `--text=${text}`, '--', channelId, parentId], { channelId, replyWrite: true });
  }

  function channelLanguages(id, episode, update) {
    const args = ['channel', 'languages'];
    if (episode !== null) {
      if (!/^[1-9]\d*$/.test(episode) || !Number.isSafeInteger(Number(episode))) throw Object.assign(new Error('单期标识无效'), { status: 400 });
      args.push(`--episode-id=${episode}`);
    }
    if (update !== undefined) {
      const { revision, policy } = update || {};
      const validPolicy = policy === 'inherit' ? episode !== null
        : policy && typeof policy === 'object' && !Array.isArray(policy);
      if (typeof revision !== 'string' || !/^[a-f0-9]{24}$/.test(revision) || !validPolicy) {
        throw Object.assign(new Error('缺少设置或设置版本'), { status: 400 });
      }
      args.push(`--revision=${revision}`, `--set=${policy === 'inherit' ? 'inherit' : JSON.stringify(policy)}`);
    }
    return runBridge([...args, '--', id]);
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
    saveCredentials: credentials.saveCredentials,
    savePlatformKey: credentials.savePlatformKey,
    activatePlatformKey: credentials.activatePlatformKey,
    deletePlatformKey: credentials.deletePlatformKey,
    revealPlatformKey: credentials.revealPlatformKey,
    exportYoutubeCredentials: credentials.exportYoutubeCredentials,
    exportChannelBundle,
    importChannelBundle,
    saveChannelProxy,
    saveChannelVoice,
    addChannel,
    renameChannel,
    deleteChannel,
    syncChannel: channelSync.syncChannel,
    listEpisodes,
    channelLanguages,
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
    syncChannelProfile,
    getAvatar,
    transferAssets,
    collectAssets,
  };
}
