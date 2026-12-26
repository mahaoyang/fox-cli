import { execFile, spawn } from 'node:child_process';

export function createBridgeCommands({ homeDir, dataDir, installed, ensureInstalled, getChannelProxy, ensureChannelProxyUrl }) {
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
    const route = await execute(bin, ['--describe-host-route', ...args], {
      help: args.includes('--help') || args.includes('-h'),
    });
    const channelId = route?.online ? route.channel_id : '';
    const url = channelId ? await ensureChannelProxyUrl(channelId, await getChannelProxy(channelId)) : null;
    return new Promise((resolve, reject) => {
      const child = spawn(bin, ['--envelope', ...args], { env: bridgeEnv(url, channelId), stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
  }

  async function runBridge(args, options = {}) {
    return execute(await ensureInstalled(), args, options);
  }

  async function execute(bin, args, { timeout = 60000, channelId = '', confirmed = false, help = false } = {}) {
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
            if (typeof parsed?.ok === 'boolean') {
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
        // argparse prints plain text for help. A missing envelope is never a successful mutation.
        if (help && !err && raw) return resolve(null);
        const message = (stderr || err?.message || '频道工具未返回有效结果').trim();
        reject(Object.assign(new Error(message), { code: 'BRIDGE_NO_RESPONSE', status: 502 }));
      });
    });
  }

  return { runCli, runBridge, bridgeEnv };
}
