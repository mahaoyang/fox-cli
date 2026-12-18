import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MCP_CLIENT_ID,
  DEFAULT_MCP_URL,
  DEFAULT_MODEL_ID,
  DEFAULT_OAUTH_AUTHORIZE_URL,
  DEFAULT_OAUTH_SCOPES,
  DEFAULT_OAUTH_TOKEN_URL,
  DEFAULT_OUTPUT_FORMAT,
  DEFAULT_VOICE_ID,
  MCP_PROTOCOL_VERSION,
  buildConfigSummary,
  callMcpTool,
  checkHy2ProxyConfig,
  createSingboxProxyPool,
  generateSoundEffect,
  getElevenLabsConfigPath,
  introspectAccount,
  isDefaultAccountLabel,
  listMcpTools,
  listModels,
  listVoices,
  normalizeAccountProxy,
  normalizeBaseUrl,
  normalizeMcpUrl,
  normalizeMode,
  normalizeOAuth,
  parseElevenLabsErrorBody,
  parseExpiresAt,
  parseImportText,
  rankAccounts,
  readRawConfig,
  refreshAccounts,
  resolveAccountFetch,
  resolveAccountStore,
  resolveSingboxBinary,
  sanitizeAccountView,
  synthesizeSpeech,
  writeRawConfig,
} from '../../../vendor/elevenlabs/core.mjs';

export const BUILTIN_ELEVENLABS_ID = 'builtin:elevenlabs';
export { getElevenLabsConfigPath };

const OAUTH_CALLBACK_PORTS = [18765, 18766, 18767, 18768, 18769];
const OAUTH_JOB_TTL_MS = 5 * 60 * 1000;

export function elevenlabsAgentEnv(base = process.env) {
  const merged = { ...process.env, ...base };
  const store = resolveAccountStore({ env: merged });
  // Only pin config path (and optional fallback API key for third-party SDKs).
  // Leaving mode/mcpUrl dynamic ensures Settings toggles take effect immediately in live agent sessions.
  const out = {
    ELEVENLABS_CONFIG_FILE: store.configPath,
  };
  const topApi = rankAccounts(store.accounts, { mode: 'api' }).find(item => item.usable);
  if (topApi?.account?.api_key && !topApi.account.proxy) {
    out.ELEVENLABS_API_KEY = topApi.account.api_key;
  }
  if (store.baseUrl && store.baseUrl !== DEFAULT_BASE_URL) {
    out.ELEVENLABS_BASE_URL = store.baseUrl;
  }
  const singboxBin = resolveSingboxBinary({ env: merged });
  if (singboxBin) {
    out.ELEVENLABS_SINGBOX_BIN = singboxBin;
  }
  return out;
}

function nextShellLabel(accounts) {
  const existing = new Set((accounts || []).map(a => String(a?.label || '').trim()));
  if (!existing.has('待授权账户')) return '待授权账户';
  for (let i = 2; i < 1000; i++) {
    const candidate = `待授权账户 ${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `待授权账户 ${Date.now()}`;
}

async function verifyOutboundWithSingbox(outbound, { checkProxy = null, singboxPath = '', env = process.env, tempDir = '' } = {}) {
  if (typeof checkProxy === 'function') {
    await checkProxy(outbound);
    return;
  }
  await checkHy2ProxyConfig(outbound, { singboxPath, env, tempDir });
}

export function getElevenLabsConfig({ env = process.env, configPath, now = Date.now() } = {}) {
  const store = resolveAccountStore({ env, configPath });
  return buildConfigSummary(store, { now });
}

export function exportElevenLabsConfig({ env = process.env, configPath } = {}) {
  const store = resolveAccountStore({ env, configPath });
  if (store.accounts.length === 0) {
    throw new Error('ElevenLabs 尚未配置');
  }
  return {
    mode: store.mode,
    base_url: store.baseUrl,
    mcp_url: store.mcpUrl,
    ...(store.mcpClientId ? { mcp_client_id: store.mcpClientId } : {}),
    accounts: store.accounts.map(acc => ({
      id: acc.id,
      label: acc.label,
      api_key: acc.api_key || '',
      ...(acc.oauth ? {
        oauth: {
          access_token: acc.oauth.access_token || '',
          refresh_token: acc.oauth.refresh_token || '',
          token_type: acc.oauth.token_type || 'Bearer',
          scope: acc.oauth.scope || '',
          expires_at: acc.oauth.expires_at || null,
          client_id: acc.oauth.client_id || '',
          obtained_at: acc.oauth.obtained_at || null,
        },
      } : {}),
      ...(acc.proxy?.outbound ? {
        proxy: {
          label: acc.proxy.label || `${acc.proxy.outbound.server}:${acc.proxy.outbound.server_port}`,
          enabled: acc.proxy.enabled !== false,
          outbound: acc.proxy.outbound,
        },
      } : {}),
      enabled: acc.enabled !== false,
      expires_at: acc.expires_at || null,
    })),
  };
}

export function updateElevenLabsSettings(
  { mode, baseUrl, mcpUrl, mcpClientId } = {},
  { env = process.env, configPath, now = Date.now() } = {},
) {
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  if (mode !== undefined) current.mode = normalizeMode(mode);
  if (baseUrl !== undefined) current.base_url = normalizeBaseUrl(baseUrl);
  if (mcpUrl !== undefined) current.mcp_url = normalizeMcpUrl(mcpUrl);
  if (mcpClientId !== undefined) current.mcp_client_id = String(mcpClientId || '').trim();
  writeRawConfig(filePath, current);
  return getElevenLabsConfig({ env, configPath: filePath, now });
}

export async function saveElevenLabsConfig(
  { id, label, apiKey, oauth, proxy, shell = false, expiresAt, enabled, mode, baseUrl, mcpUrl, mcpClientId, accounts: bulkAccounts, introspect = true } = {},
  { env = process.env, configPath, fetchImpl = fetch, proxyPool = null, proxyResolver = null, checkProxy = null, singboxPath = '', tempDir = '', now = Date.now() } = {},
) {
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  if (mode !== undefined) current.mode = normalizeMode(mode);
  if (baseUrl !== undefined) current.base_url = normalizeBaseUrl(baseUrl);
  if (mcpUrl !== undefined) current.mcp_url = normalizeMcpUrl(mcpUrl);
  if (mcpClientId !== undefined) current.mcp_client_id = String(mcpClientId || '').trim();

  if (Array.isArray(bulkAccounts)) {
    const merged = [];
    const seen = new Set();
    for (let i = 0; i < bulkAccounts.length; i++) {
      const item = bulkAccounts[i];
      const key = String(item?.api_key ?? item?.apiKey ?? '').trim();
      const normOAuth = normalizeOAuth(item?.oauth);
      const normProxy = normalizeAccountProxy(item?.proxy);
      if (!key && !normOAuth && !normProxy) continue;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      const existing = current.accounts.find(a => (key && a.api_key === key) || (item.id && a.id === item.id));
      merged.push({
        id: String(item?.id || existing?.id || `el_${crypto.randomBytes(4).toString('hex')}`),
        label: String(item?.label ?? item?.name ?? existing?.label ?? '').trim() || `账户 ${merged.length + 1}`,
        api_key: key,
        oauth: normOAuth || existing?.oauth || null,
        proxy: normProxy || existing?.proxy || null,
        enabled: item?.enabled !== undefined ? Boolean(item.enabled) : (existing ? existing.enabled !== false : true),
        expires_at: item?.expiresAt !== undefined || item?.expires_at !== undefined
          ? parseExpiresAt(item.expiresAt ?? item.expires_at)
          : (existing?.expires_at ?? null),
        quota: existing && existing.api_key === key ? existing.quota : null,
      });
    }
    writeRawConfig(filePath, { ...current, accounts: merged });
    return getElevenLabsConfig({ env, configPath: filePath, now });
  }

  const key = String(apiKey || '').trim();
  const normOAuth = normalizeOAuth(oauth);
  const hasProxyInput = proxy !== undefined && proxy !== null && proxy !== '';
  const normProxy = hasProxyInput ? normalizeAccountProxy(proxy, { strict: true }) : null;
  if (normProxy) {
    await verifyOutboundWithSingbox(normProxy.outbound, { checkProxy, singboxPath, env, tempDir });
  }

  if (shell && !key && !normOAuth) {
    const target = {
      id: String(id || '').trim() || `el_${crypto.randomBytes(4).toString('hex')}`,
      label: String(label || '').trim() || nextShellLabel(current.accounts),
      api_key: '',
      oauth: null,
      proxy: normProxy,
      enabled: enabled !== undefined ? Boolean(enabled) : true,
      expires_at: expiresAt !== undefined ? parseExpiresAt(expiresAt) : null,
      quota: null,
    };
    current.accounts.push(target);
    writeRawConfig(filePath, current);
    const summary = getElevenLabsConfig({ env, configPath: filePath, now });
    return { ...summary, accountId: target.id };
  }

  if (!key && !normOAuth) {
    throw new Error('请填写 ElevenLabs API Key 或提供 MCP OAuth 凭证');
  }
  const parsedExpiry = expiresAt !== undefined ? parseExpiresAt(expiresAt) : undefined;
  const existing = current.accounts.find(acc => (id && acc.id === id) || (key && acc.api_key === key));

  let target;
  if (existing) {
    const keyChanged = Boolean(key && existing.api_key !== key);
    if (label !== undefined && String(label).trim()) existing.label = String(label).trim();
    if (key) existing.api_key = key;
    if (normOAuth) existing.oauth = normOAuth;
    if (normProxy) {
      proxyPool?.stopAccount(existing.id);
      existing.proxy = normProxy;
    }
    if (enabled !== undefined) existing.enabled = Boolean(enabled);
    if (parsedExpiry !== undefined) existing.expires_at = parsedExpiry;
    if (keyChanged) existing.quota = null;
    target = existing;
  } else {
    target = {
      id: String(id || '').trim() || `el_${crypto.randomBytes(4).toString('hex')}`,
      label: String(label || '').trim() || `账户 ${current.accounts.length + 1}`,
      api_key: key,
      oauth: normOAuth,
      proxy: normProxy,
      enabled: enabled !== undefined ? Boolean(enabled) : true,
      expires_at: parsedExpiry ?? null,
      quota: null,
    };
    current.accounts.push(target);
  }

  writeRawConfig(filePath, current);

  if (introspect) {
    target.quota = await introspectAccount(target, {
      baseUrl: current.base_url,
      mcpUrl: current.mcp_url,
      oauthTokenUrl: String(env.ELEVENLABS_OAUTH_TOKEN_URL || DEFAULT_OAUTH_TOKEN_URL).trim(),
      defaultClientId: current.mcp_client_id || DEFAULT_MCP_CLIENT_ID,
      fetchImpl,
      proxyPool,
      proxyResolver,
      env,
      singboxPath,
      now,
    });
    writeRawConfig(filePath, current);
  }

  const summary = getElevenLabsConfig({ env, configPath: filePath, now });
  return { ...summary, accountId: target.id };
}

export async function updateElevenLabsAccountProxy(
  id,
  { proxy, json, outbound, label, enabled, clear = false } = {},
  { env = process.env, configPath, proxyPool = null, checkProxy = null, singboxPath = '', tempDir = '', now = Date.now() } = {},
) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('缺少账户 ID');
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  const target = current.accounts.find(acc => acc.id === targetId);
  if (!target) throw new Error('未找到指定的 ElevenLabs 账户');

  if (clear) {
    proxyPool?.stopAccount(targetId);
    target.proxy = null;
    writeRawConfig(filePath, current);
    return getElevenLabsConfig({ env, configPath: filePath, now });
  }

  const hasNewProxy = proxy !== undefined || json !== undefined || outbound !== undefined;
  if (hasNewProxy) {
    const rawProxy = proxy !== undefined
      ? proxy
      : (json !== undefined ? { json, label, enabled } : { outbound, label, enabled });
    const normalized = normalizeAccountProxy(rawProxy, { strict: true });
    if (enabled !== undefined) normalized.enabled = Boolean(enabled);
    if (label !== undefined && String(label).trim()) normalized.label = String(label).trim();
    await verifyOutboundWithSingbox(normalized.outbound, { checkProxy, singboxPath, env, tempDir });
    proxyPool?.stopAccount(targetId);
    target.proxy = normalized;
    writeRawConfig(filePath, current);
    return getElevenLabsConfig({ env, configPath: filePath, now });
  }

  if (enabled !== undefined) {
    if (!target.proxy?.outbound) {
      throw new Error('该账户尚未配置 HY2 代理');
    }
    target.proxy = { ...target.proxy, enabled: Boolean(enabled) };
    if (!target.proxy.enabled) proxyPool?.stopAccount(targetId);
    writeRawConfig(filePath, current);
    return getElevenLabsConfig({ env, configPath: filePath, now });
  }

  throw new Error('请拖入 HY2 JSON 代理配置');
}

export async function updateElevenLabsAccount(
  id,
  { label, apiKey, oauth, clearOAuth = false, enabled, expiresAt, introspect = true } = {},
  { env = process.env, configPath, fetchImpl = fetch, proxyPool = null, proxyResolver = null, singboxPath = '', now = Date.now() } = {},
) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('缺少账户 ID');
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  const target = current.accounts.find(acc => acc.id === targetId);
  if (!target) throw new Error('未找到指定的 ElevenLabs 账户');

  if (label !== undefined) {
    const clean = String(label).trim();
    if (clean) target.label = clean;
  }
  if (enabled !== undefined) {
    target.enabled = Boolean(enabled);
    if (!target.enabled) proxyPool?.stopAccount(targetId);
  }
  if (expiresAt !== undefined) {
    target.expires_at = parseExpiresAt(expiresAt);
  }
  if (clearOAuth) {
    target.oauth = null;
  } else if (oauth !== undefined) {
    target.oauth = normalizeOAuth(oauth);
  }
  let keyChanged = false;
  if (apiKey !== undefined && String(apiKey).trim()) {
    const nextKey = String(apiKey).trim();
    if (current.accounts.some(acc => acc.id !== targetId && acc.api_key === nextKey)) {
      throw new Error('该 API Key 已存在于其他账户中');
    }
    keyChanged = nextKey !== target.api_key;
    target.api_key = nextKey;
    if (keyChanged) target.quota = null;
  }

  writeRawConfig(filePath, current);

  if ((keyChanged || oauth) && introspect) {
    target.quota = await introspectAccount(target, {
      baseUrl: current.base_url,
      mcpUrl: current.mcp_url,
      oauthTokenUrl: String(env.ELEVENLABS_OAUTH_TOKEN_URL || DEFAULT_OAUTH_TOKEN_URL).trim(),
      defaultClientId: current.mcp_client_id || DEFAULT_MCP_CLIENT_ID,
      fetchImpl,
      proxyPool,
      proxyResolver,
      env,
      singboxPath,
      now,
    });
    writeRawConfig(filePath, current);
  }

  return getElevenLabsConfig({ env, configPath: filePath, now });
}

export function deleteElevenLabsAccount(id, { env = process.env, configPath, proxyPool = null, now = Date.now() } = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('缺少账户 ID');
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  const next = current.accounts.filter(acc => acc.id !== targetId);
  if (next.length === current.accounts.length) {
    throw new Error('未找到指定的 ElevenLabs 账户');
  }
  proxyPool?.stopAccount(targetId);
  writeRawConfig(filePath, { ...current, accounts: next });
  return getElevenLabsConfig({ env, configPath: filePath, now });
}

export function importElevenLabsConfig({ text } = {}, { env = process.env, configPath, now = Date.now() } = {}) {
  const parsed = parseImportText(text);
  const filePath = configPath || getElevenLabsConfigPath(env);
  const current = readRawConfig(filePath);
  if (parsed.mode) current.mode = normalizeMode(parsed.mode);
  if (parsed.baseUrl) current.base_url = normalizeBaseUrl(parsed.baseUrl);
  if (parsed.mcpUrl) current.mcp_url = normalizeMcpUrl(parsed.mcpUrl);
  if (parsed.mcpClientId !== undefined) current.mcp_client_id = String(parsed.mcpClientId || '').trim();

  let added = 0;
  let updated = 0;
  for (const item of parsed.accounts) {
    const key = String(item.apiKey || '').trim();
    const normOAuth = normalizeOAuth(item.oauth);
    const normProxy = normalizeAccountProxy(item.proxy);
    if (!key && !normOAuth && !normProxy) continue;
    const expiry = item.expiresAt !== undefined ? parseExpiresAt(item.expiresAt) : undefined;
    const existing = current.accounts.find(acc =>
      (item.id && acc.id === item.id)
      || (key && acc.api_key === key)
      || (normOAuth?.refresh_token && acc.oauth?.refresh_token === normOAuth.refresh_token),
    );
    if (existing) {
      if (item.label) existing.label = String(item.label).trim();
      if (key) existing.api_key = key;
      if (normOAuth) existing.oauth = normOAuth;
      if (normProxy) existing.proxy = normProxy;
      if (item.enabled !== undefined) existing.enabled = Boolean(item.enabled);
      if (expiry !== undefined) existing.expires_at = expiry;
      updated++;
    } else {
      current.accounts.push({
        id: String(item.id || '').trim() || `el_${crypto.randomBytes(4).toString('hex')}`,
        label: String(item.label || '').trim() || `账户 ${current.accounts.length + 1}`,
        api_key: key,
        oauth: normOAuth,
        proxy: normProxy,
        enabled: item.enabled !== false,
        expires_at: expiry ?? null,
        quota: null,
      });
      added++;
    }
  }

  writeRawConfig(filePath, current);
  return { ...getElevenLabsConfig({ env, configPath: filePath, now }), importedCount: added + updated, added, updated };
}

export function clearElevenLabsConfig({ env = process.env, configPath, proxyPool = null, now = Date.now() } = {}) {
  const filePath = configPath || getElevenLabsConfigPath(env);
  proxyPool?.closeAll();
  if (!fs.existsSync(filePath)) return getElevenLabsConfig({ env, configPath: filePath, now });
  const current = readRawConfig(filePath);
  writeRawConfig(filePath, { ...current, accounts: [] });
  return getElevenLabsConfig({ env, configPath: filePath, now });
}

export async function refreshElevenLabsAccounts(
  { id = null, onlyStale = false } = {},
  { env = process.env, configPath, fetchImpl = fetch, proxyPool = null, proxyResolver = null, singboxPath = '', now = Date.now() } = {},
) {
  const store = await refreshAccounts({ id, onlyStale, env, configPath, fetchImpl, proxyPool, proxyResolver, singboxPath, now });
  return buildConfigSummary(store, { now });
}

export async function selectNextElevenLabsAccount(
  { mode = null, requiredChars = 1, refreshStale = false } = {},
  { env = process.env, configPath, fetchImpl = fetch, proxyPool = null, proxyResolver = null, singboxPath = '', now = Date.now() } = {},
) {
  const store = refreshStale
    ? await refreshAccounts({ onlyStale: true, env, configPath, fetchImpl, proxyPool, proxyResolver, singboxPath, now })
    : resolveAccountStore({ env, configPath });
  const effectiveMode = normalizeMode(mode || store.mode);
  const chars = Math.max(1, Number(requiredChars) || 1);
  const ranked = rankAccounts(store.accounts, { mode: effectiveMode, now, requiredChars: chars });
  const top = ranked.find(item => item.usable) || null;
  return {
    mode: effectiveMode,
    selected: top ? sanitizeAccountView(top) : null,
    summary: buildConfigSummary(store, { mode: effectiveMode, now, requiredChars: chars }),
  };
}

export async function synthesizeElevenLabsPreview(
  { voiceId, referenceId, text, modelId, model, outputFormat, mode, accountId } = {},
  options = {},
) {
  const cleanText = String(text || '').trim() || '你好，这是一段 ElevenLabs 音色试听。';
  return synthesizeSpeech({
    text: cleanText.slice(0, 200),
    voiceId: String(voiceId || referenceId || DEFAULT_VOICE_ID).trim() || DEFAULT_VOICE_ID,
    modelId: String(modelId || model || DEFAULT_MODEL_ID).trim() || DEFAULT_MODEL_ID,
    outputFormat: String(outputFormat || DEFAULT_OUTPUT_FORMAT).trim() || DEFAULT_OUTPUT_FORMAT,
    mode: mode || null,
    accountId: accountId || null,
    ...options,
  });
}

function base64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function listenOnAvailablePort(server, ports = OAUTH_CALLBACK_PORTS) {
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const onError = err => { server.off('listening', onListen); reject(err); };
        const onListen = () => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListen);
        server.listen(port, '127.0.0.1');
      });
      server.unref();
      return port;
    } catch (error) {
      if (error?.code !== 'EADDRINUSE' && error?.code !== 'EACCES') throw error;
    }
  }
  throw new Error(`本地 OAuth 回调端口（${ports[0]}-${ports.at(-1)}）均已被占用`);
}

function oauthResultHtml(ok, message) {
  const title = ok ? 'ElevenLabs MCP 授权成功' : 'ElevenLabs MCP 授权失败';
  const safeMsg = String(message || '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#161812;color:#f3f0e6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{max-width:440px;padding:24px 28px;border:1px solid #393d2e;border-radius:12px;background:#1f221a;text-align:center}
h1{font-size:18px;margin:0 0 10px;color:${ok ? '#a8d17f' : '#f08a80'}}p{font-size:14px;color:#c9c4b4;line-height:1.6;margin:0}</style></head>
<body><div class="card"><h1>${title}</h1><p>${safeMsg}</p></div></body></html>`;
}

export function createElevenLabsOAuthManager({
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  callbackPorts = OAUTH_CALLBACK_PORTS,
} = {}) {
  const jobs = new Map();

  function cleanupJob(jobId) {
    const job = jobs.get(jobId);
    if (!job) return;
    clearTimeout(job.timer);
    if (job.server) {
      try { job.server.close(); job.server.closeAllConnections?.(); } catch { /* ignore */ }
      job.server = null;
    }
  }

  function serializeJob(job) {
    if (!job) return null;
    return {
      jobId: job.jobId,
      status: job.status,
      authUrl: job.authUrl,
      redirectUri: job.redirectUri,
      clientId: job.clientId,
      accountId: job.accountId || null,
      error: job.error || null,
      config: job.config || null,
    };
  }

  async function start({ accountId = null, label = '', expiresAt = undefined, scopes = DEFAULT_OAUTH_SCOPES, clientId: customClientId } = {}) {
    const filePath = configPath || getElevenLabsConfigPath(env);
    const store = resolveAccountStore({ env, configPath: filePath });
    const targetAccountId = accountId ? String(accountId).trim() : null;
    if (targetAccountId) {
      const targetAcc = store.accounts.find(acc => acc.id === targetAccountId);
      if (!targetAcc) {
        throw new Error('未找到指定的 ElevenLabs 账户');
      }
      if (targetAcc.proxy?.outbound && targetAcc.proxy.enabled === false) {
        throw new Error('该账户代理已暂停，已阻止直连；请先启用代理或清除代理');
      }
    }
    const authorizeUrl = String(env.ELEVENLABS_OAUTH_AUTHORIZE_URL || DEFAULT_OAUTH_AUTHORIZE_URL).trim();
    const tokenUrl = store.oauthTokenUrl || DEFAULT_OAUTH_TOKEN_URL;
    const clientId = String(customClientId || store.mcpClientId || DEFAULT_MCP_CLIENT_ID).trim();
    const jobId = `elo_${crypto.randomBytes(6).toString('hex')}`;
    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());

    const job = {
      jobId,
      status: 'pending',
      authUrl: '',
      redirectUri: '',
      clientId,
      accountId: targetAccountId,
      error: null,
      config: null,
      server: null,
      timer: null,
    };

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404).end('Not found');
          return;
        }
        const err = reqUrl.searchParams.get('error');
        const errDesc = reqUrl.searchParams.get('error_description');
        const returnedState = reqUrl.searchParams.get('state');
        const code = reqUrl.searchParams.get('code');

        if (err) {
          job.status = 'error';
          job.error = errDesc || `ElevenLabs 拒绝了授权（${err}）`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }
        if (!code || returnedState !== state) {
          job.status = 'error';
          job.error = 'OAuth 回调缺少授权码或 state 校验失败';
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        const latestStore = resolveAccountStore({ env, configPath: filePath });
        const targetAcc = job.accountId ? latestStore.accounts.find(acc => acc.id === job.accountId) : null;
        if (job.accountId && !targetAcc) {
          job.status = 'error';
          job.error = '目标 ElevenLabs 账户已不存在';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }
        const accountFetch = await resolveAccountFetch(targetAcc, {
          fetchImpl,
          proxyPool,
          proxyResolver,
          env,
          singboxPath,
        });

        const form = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: job.redirectUri,
          client_id: clientId,
          code_verifier: codeVerifier,
          resource: store.mcpUrl || DEFAULT_MCP_URL,
        });

        const tokenResp = await accountFetch(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: form.toString(),
          signal: AbortSignal.timeout(20000),
        });
        if (!tokenResp.ok) {
          const parsed = await parseElevenLabsErrorBody(tokenResp);
          job.status = 'error';
          job.error = parsed.message || `换取 OAuth Token 失败（HTTP ${tokenResp.status}）`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        const tokenData = await tokenResp.json();
        const now = Date.now();
        const expiresIn = Number(tokenData.expires_in);
        const oauthPayload = normalizeOAuth({
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token || '',
          token_type: tokenData.token_type || 'Bearer',
          scope: tokenData.scope || (Array.isArray(scopes) ? scopes.join(' ') : String(scopes || '')),
          expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now + expiresIn * 1000).toISOString() : null,
          client_id: clientId,
          obtained_at: new Date(now).toISOString(),
          invalid: false,
          error: null,
        });

        if (!oauthPayload) {
          job.status = 'error';
          job.error = 'OAuth 令牌响应缺少 access_token';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        let resolvedLabel = String(label || '').trim();
        const shouldSyncLabel = !resolvedLabel && (!targetAcc || isDefaultAccountLabel(targetAcc.label));
        if (shouldSyncLabel && oauthPayload.access_token) {
          try {
            const userResp = await accountFetch(`${store.baseUrl}/v1/user`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${oauthPayload.access_token}`, Accept: 'application/json' },
              signal: AbortSignal.timeout(8000),
            });
            if (userResp.ok) {
              const user = await userResp.json();
              const name = String(user?.first_name || '').trim();
              const email = String(user?.email || '').trim();
              resolvedLabel = name || (email ? email.split('@')[0] : '');
            }
          } catch { /* ignore best-effort profile lookup */ }
        }

        let updated;
        if (job.accountId) {
          updated = await updateElevenLabsAccount(
            job.accountId,
            {
              ...(resolvedLabel ? { label: resolvedLabel } : {}),
              oauth: oauthPayload,
              introspect: true,
            },
            { env, configPath: filePath, fetchImpl, proxyPool, proxyResolver, singboxPath, now },
          );
        } else {
          updated = await saveElevenLabsConfig(
            { label: resolvedLabel || 'ElevenLabs 账户', oauth: oauthPayload, expiresAt, introspect: true },
            { env, configPath: filePath, fetchImpl, proxyPool, proxyResolver, singboxPath, now },
          );
          job.accountId = updated.accountId;
        }

        job.status = 'completed';
        job.config = updated;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          oauthResultHtml(true, '授权已完成，可关闭此页面并返回 Fox CLI 设置查看额度与优先级。'),
        );
        cleanupJob(jobId);
      } catch (error) {
        job.status = 'error';
        job.error = error?.message || 'OAuth 回调处理失败';
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
        }
        cleanupJob(jobId);
      }
    });

    const port = await listenOnAvailablePort(server, callbackPorts);
    job.server = server;
    job.redirectUri = `http://127.0.0.1:${port}/callback`;

    const auth = new URL(authorizeUrl);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', clientId);
    auth.searchParams.set('redirect_uri', job.redirectUri);
    auth.searchParams.set('scope', Array.isArray(scopes) ? scopes.join(' ') : String(scopes || DEFAULT_OAUTH_SCOPES.join(' ')));
    auth.searchParams.set('state', state);
    auth.searchParams.set('code_challenge', codeChallenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    auth.searchParams.set('resource', store.mcpUrl || DEFAULT_MCP_URL);
    job.authUrl = auth.toString();

    job.timer = setTimeout(() => {
      if (job.status === 'pending') {
        job.status = 'expired';
        job.error = 'OAuth 授权超时（5 分钟内未完成）';
      }
      cleanupJob(jobId);
    }, OAUTH_JOB_TTL_MS);
    job.timer.unref?.();

    jobs.set(jobId, job);
    return serializeJob(job);
  }

  function get(jobId) {
    return serializeJob(jobs.get(String(jobId || '').trim()));
  }

  function cancel(jobId) {
    const job = jobs.get(String(jobId || '').trim());
    if (!job) return { ok: true, status: 'cancelled' };
    if (job.status === 'pending') {
      job.status = 'cancelled';
      job.error = '已取消授权';
    }
    cleanupJob(job.jobId);
    return serializeJob(job);
  }

  return { start, get, cancel };
}

function writeAudioResponse(res, audio) {
  const headers = {
    'Content-Type': audio.contentType || 'audio/mpeg',
    'Content-Length': audio.buffer.length,
    'Cache-Control': 'no-store',
  };
  if (audio.mode) headers['X-ElevenLabs-Mode'] = audio.mode;
  if (audio.account?.id) headers['X-ElevenLabs-Account-Id'] = audio.account.id;
  if (audio.account?.label) headers['X-ElevenLabs-Account-Label'] = encodeURIComponent(audio.account.label);
  if (audio.characterCost != null) headers['X-ElevenLabs-Character-Cost'] = String(audio.characterCost);
  if (audio.account?.remaining != null) headers['X-ElevenLabs-Remaining'] = String(audio.account.remaining);
  res.writeHead(200, headers);
  res.end(audio.buffer);
  return true;
}

export function createElevenLabsRoutes({
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  checkProxy = null,
  singboxPath = '',
  tempDir = '',
  callbackPorts,
} = {}) {
  const opts = () => ({ env, configPath, fetchImpl, proxyPool, proxyResolver, checkProxy, singboxPath, tempDir, now: Date.now() });
  const oauthManager = createElevenLabsOAuthManager({ env, configPath, fetchImpl, proxyPool, proxyResolver, singboxPath, callbackPorts });

  return async ({ req, res, url, body, sendJson }) => {
    if (!url.pathname.startsWith('/api/elevenlabs')) return undefined;

    try {
      if (url.pathname === '/api/elevenlabs/settings' && (req.method === 'PATCH' || req.method === 'PUT')) {
        const payload = await body(req);
        return sendJson(res, 200, updateElevenLabsSettings(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/accounts' && req.method === 'GET') {
        return sendJson(res, 200, getElevenLabsConfig(opts()));
      }
      if (url.pathname === '/api/elevenlabs/accounts' && req.method === 'POST') {
        const payload = await body(req);
        return sendJson(res, 200, await saveElevenLabsConfig(payload || {}, opts()));
      }
      const proxyMatch = /^\/api\/elevenlabs\/accounts\/([^/]+)\/proxy$/.exec(url.pathname);
      if (proxyMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
        const id = decodeURIComponent(proxyMatch[1]);
        const payload = await body(req);
        return sendJson(res, 200, await updateElevenLabsAccountProxy(id, payload || {}, opts()));
      }
      const accountMatch = /^\/api\/elevenlabs\/accounts\/([^/]+)$/.exec(url.pathname);
      if (accountMatch) {
        const id = decodeURIComponent(accountMatch[1]);
        if (req.method === 'PATCH' || req.method === 'PUT') {
          const payload = await body(req);
          return sendJson(res, 200, await updateElevenLabsAccount(id, payload || {}, opts()));
        }
        if (req.method === 'DELETE') {
          return sendJson(res, 200, deleteElevenLabsAccount(id, opts()));
        }
      }
      if (url.pathname === '/api/elevenlabs/oauth/start' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await oauthManager.start(payload || {}));
      }
      const oauthJobMatch = /^\/api\/elevenlabs\/oauth\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
      if (oauthJobMatch) {
        const jobId = decodeURIComponent(oauthJobMatch[1]);
        const isCancel = Boolean(oauthJobMatch[2]);
        if (isCancel && req.method === 'POST') {
          return sendJson(res, 200, oauthManager.cancel(jobId));
        }
        if (!isCancel && req.method === 'GET') {
          const job = oauthManager.get(jobId);
          if (!job) return sendJson(res, 404, { error: 'OAuth 授权任务不存在' });
          return sendJson(res, 200, job);
        }
      }
      if (url.pathname === '/api/elevenlabs/oauth/token' && req.method === 'POST') {
        const payload = await body(req);
        const oauthPayload = normalizeOAuth({
          access_token: payload?.accessToken ?? payload?.access_token,
          refresh_token: payload?.refreshToken ?? payload?.refresh_token,
          expires_at: payload?.tokenExpiresAt ?? payload?.expires_at ?? null,
          client_id: payload?.clientId ?? payload?.client_id ?? '',
          obtained_at: new Date().toISOString(),
          invalid: false,
          error: null,
        });
        if (!oauthPayload) {
          return sendJson(res, 400, { error: '请填写有效的 MCP OAuth Access Token 或 Refresh Token' });
        }
        if (payload?.accountId) {
          return sendJson(res, 200, await updateElevenLabsAccount(
            payload.accountId,
            { oauth: oauthPayload, introspect: payload?.introspect !== false },
            opts(),
          ));
        }
        return sendJson(res, 200, await saveElevenLabsConfig(
          {
            label: payload?.label || 'MCP 账户',
            oauth: oauthPayload,
            expiresAt: payload?.expiresAt,
            introspect: payload?.introspect !== false,
          },
          opts(),
        ));
      }
      if (url.pathname === '/api/elevenlabs/refresh' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await refreshElevenLabsAccounts(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/select' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await selectNextElevenLabsAccount(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/mcp/tools' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        const includeAgents = url.searchParams.get('includeAgents') === '1' || url.searchParams.get('includeAgents') === 'true';
        return sendJson(res, 200, await listMcpTools({ accountId, includeAgents, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/mcp/call' && req.method === 'POST') {
        const payload = await body(req);
        return sendJson(res, 200, await callMcpTool({ ...(payload || {}), ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/mcp' && req.method === 'POST') {
        const msg = await body(req);
        if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
          return sendJson(res, 400, { error: '无效的 JSON-RPC 请求' });
        }
        if (msg.id === undefined || msg.id === null) {
          res.writeHead(202).end();
          return true;
        }
        if (msg.method === 'initialize') {
          return sendJson(res, 200, {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'fox-elevenlabs-pool', version: '1.0.0' },
            },
          });
        }
        if (msg.method === 'ping') {
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: {} });
        }
        if (msg.method === 'tools/list') {
          const listed = await listMcpTools(opts());
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: listed.tools } });
        }
        if (msg.method === 'tools/call') {
          const called = await callMcpTool({
            name: msg.params?.name,
            arguments: msg.params?.arguments || {},
            ...opts(),
          });
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: called.result });
        }
        return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
      }
      if (url.pathname === '/api/elevenlabs/voices' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        const mode = url.searchParams.get('mode') || null;
        return sendJson(res, 200, await listVoices({ mode, accountId, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/models' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        return sendJson(res, 200, await listModels({ accountId, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/preview' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await synthesizeElevenLabsPreview(payload || {}, opts());
        return writeAudioResponse(res, audio);
      }
      if (url.pathname === '/api/elevenlabs/tts' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await synthesizeSpeech({ ...(payload || {}), ...opts() });
        return writeAudioResponse(res, audio);
      }
      if (url.pathname === '/api/elevenlabs/sfx' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await generateSoundEffect({ ...(payload || {}), ...opts() });
        return writeAudioResponse(res, audio);
      }
      return undefined;
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 400;
      return sendJson(res, status, { error: error?.message || 'ElevenLabs 请求失败', ...(error?.code ? { code: error.code } : {}) });
    }
  };
}

function publishFiles({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'elevenlabs');
  const bundledDir = ROOT ? path.join(ROOT, 'vendor', 'elevenlabs') : '';
  if (!bundledDir || !fs.existsSync(bundledDir)) return;
  try {
    fs.mkdirSync(homeDir, { recursive: true });
    for (const file of ['SKILL.md', 'core.mjs', 'elevenlabs_cli.mjs']) {
      const src = path.join(bundledDir, file);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(homeDir, file);
      const content = fs.readFileSync(src, 'utf8');
      if (!fs.existsSync(dst) || fs.readFileSync(dst, 'utf8') !== content) {
        fs.writeFileSync(dst, content, 'utf8');
      }
    }
  } catch {
    // ignore sync errors
  }
}

export function getBuiltinElevenLabsTool({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'elevenlabs');
  const skillPath = path.join(homeDir, 'SKILL.md');
  const bundledPath = ROOT ? path.join(ROOT, 'vendor', 'elevenlabs', 'SKILL.md') : '';
  const effectiveSkillPath = fs.existsSync(skillPath) ? skillPath : (bundledPath && fs.existsSync(bundledPath) ? bundledPath : '');
  return {
    id: BUILTIN_ELEVENLABS_ID,
    name: 'elevenlabs',
    displayName: 'ElevenLabs',
    path: fs.existsSync(homeDir) ? homeDir : path.dirname(effectiveSkillPath || homeDir),
    description: 'ElevenLabs 多账户 MCP（5折积分）与 API 双模式语音合成、音效与创意工具，支持自动自省额度/过期并优先消耗过期最早的账户',
    contractPath: effectiveSkillPath,
    exists: Boolean(effectiveSkillPath),
    builtin: true,
  };
}

export function createElevenLabsComponent({ ROOT = '', DATA, runtimes = null } = {}) {
  publishFiles({ ROOT, DATA });
  const proxyTempDir = DATA ? path.join(DATA, 'elevenlabs', 'proxies') : '';
  const resolveBinary = async () => {
    if (runtimes?.resolve) {
      try {
        const resolved = await runtimes.resolve('sing-box');
        if (resolved) return resolved;
      } catch { /* fallback to PATH / managed versions.json */ }
    }
    return resolveSingboxBinary();
  };
  const proxyPool = createSingboxProxyPool({ tempDir: proxyTempDir, resolveBinary });
  process.once('exit', () => proxyPool.closeAll());
  const checkProxy = async (outbound) => {
    const bin = await resolveBinary();
    return checkHy2ProxyConfig(outbound, { singboxPath: bin, tempDir: proxyTempDir });
  };
  return {
    id: BUILTIN_ELEVENLABS_ID,
    route: createElevenLabsRoutes({ proxyPool, checkProxy, tempDir: proxyTempDir }),
    describe: () => getBuiltinElevenLabsTool({ ROOT, DATA }),
    settings: {
      key: 'elevenlabs-config',
      read: getElevenLabsConfig,
      save: (payload, options) => saveElevenLabsConfig(payload, { ...(options || {}), proxyPool, checkProxy, tempDir: proxyTempDir }),
      import: importElevenLabsConfig,
      export: exportElevenLabsConfig,
      clear: (options) => clearElevenLabsConfig({ ...(options || {}), proxyPool }),
    },
  };
}
