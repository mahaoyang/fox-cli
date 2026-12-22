import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MCP_CLIENT_ID,
  DEFAULT_MODEL_ID,
  DEFAULT_OAUTH_TOKEN_URL,
  DEFAULT_OUTPUT_FORMAT,
  DEFAULT_VOICE_ID,
  buildConfigSummary,
  checkHy2ProxyConfig,
  getElevenLabsConfigPath,
  introspectAccount,
  normalizeAccountProxy,
  normalizeBaseUrl,
  normalizeMcpUrl,
  normalizeMode,
  normalizeOAuth,
  parseExpiresAt,
  parseImportText,
  rankAccounts,
  readRawConfig,
  refreshAccounts,
  resolveAccountStore,
  resolveSingboxBinary,
  sanitizeAccountView,
  synthesizeSpeech,
  writeRawConfig,
} from '../../../../vendor/elevenlabs/core.mjs';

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
