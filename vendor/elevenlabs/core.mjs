import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

export const DEFAULT_BASE_URL = 'https://api.elevenlabs.io';
export const CREATIVE_MCP_URL = 'https://api.elevenlabs.io/v1/mcp-creative';
export const DEFAULT_MCP_URL = CREATIVE_MCP_URL;
export const LEGACY_MCP_URL = 'https://api.elevenlabs.io/v1/mcp';
export const DEFAULT_OAUTH_AUTHORIZE_URL = 'https://elevenlabs.io/app/oauth/authorize';
export const DEFAULT_OAUTH_TOKEN_URL = 'https://api.us.elevenlabs.io/v1/oauth/token';
export const DEFAULT_MCP_CLIENT_ID = 'https://cdn.jsdelivr.net/gh/mahaoyang/fox-cli@main/docs/elevenlabs-mcp-client.json';
export const DEFAULT_OAUTH_SCOPES = [
  'user_read',
  'text_to_speech',
  'voice_generation',
  'speech_history_read',
  'flows',
  'image_video_generation',
];
export const DEFAULT_MODE = 'api';
export const DEFAULT_MODEL_ID = 'eleven_multilingual_v2';
export const DEFAULT_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb'; // George (premade)
export const DEFAULT_OUTPUT_FORMAT = 'mp3_44100_128';
export const DEFAULT_STALE_MS = 5 * 60 * 1000;
export const MCP_PROTOCOL_VERSION = '2025-03-26';

const EXPIRED_SUBSCRIPTION_STATUSES = new Set([
  'incomplete_expired',
  'unpaid',
  'disabled',
  'free_disabled',
  'expired',
  'invalid',
]);

export class ElevenLabsError extends Error {
  constructor(message, { status = 0, code = '', accountId = '', accountLabel = '', retryable = false, accountFault = false, detail = null } = {}) {
    super(message);
    this.name = 'ElevenLabsError';
    this.status = status;
    this.code = code;
    this.accountId = accountId;
    this.accountLabel = accountLabel;
    this.retryable = retryable;
    this.accountFault = accountFault;
    this.detail = detail;
  }
}

export function getElevenLabsConfigPath(env = process.env) {
  const override = String(env.ELEVENLABS_CONFIG_FILE || '').trim();
  if (override) {
    return override.startsWith('~') ? path.join(os.homedir(), override.slice(1)) : path.resolve(override);
  }
  const xdg = String(env.XDG_CONFIG_HOME || '').trim();
  const root = xdg || path.join(os.homedir(), '.config');
  return path.join(root, 'elevenlabs', 'config.json');
}

export function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}****${s.slice(-4)}`;
}

export function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
}

export function normalizeMcpUrl(value) {
  const clean = String(value || '').trim().replace(/\/+$/, '');
  if (!clean || clean === LEGACY_MCP_URL) return DEFAULT_MCP_URL;
  return clean;
}

export function normalizeMode(value) {
  return String(value || '').trim().toLowerCase() === 'mcp' ? 'mcp' : 'api';
}

export function parseExpiresAt(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) throw new Error('到期时间格式无效');
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T23:59:59.999Z`);
    if (!Number.isFinite(ms)) throw new Error('到期时间格式无效');
    return s;
  }
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const ms = n < 1e12 ? n * 1000 : n;
    return new Date(ms).toISOString();
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error('到期时间格式无效');
  return new Date(ms).toISOString();
}

export function parseExpiresAtMs(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T23:59:59.999Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function writeAtomicJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(temp, payload, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(temp, 0o600); } catch { /* ignore */ }
  }
  try {
    fs.renameSync(temp, filePath);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
}

function finiteNonNeg(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

function normalizeQuota(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const count = finiteNonNeg(raw.character_count);
  const limit = finiteNonNeg(raw.character_limit);
  const rawRemaining = finiteNonNeg(raw.remaining);
  const remaining = rawRemaining !== null
    ? rawRemaining
    : (count !== null && limit !== null ? Math.max(0, limit - count) : null);
  const rawReset = finiteNonNeg(raw.next_reset_unix);
  const nextResetUnix = rawReset !== null && rawReset > 0 ? rawReset : null;
  return {
    checked_at: typeof raw.checked_at === 'string' && raw.checked_at ? raw.checked_at : null,
    tier: typeof raw.tier === 'string' ? raw.tier : '',
    status: typeof raw.status === 'string' ? raw.status : '',
    character_count: count,
    character_limit: limit,
    remaining,
    next_reset_unix: nextResetUnix,
    next_reset_at: nextResetUnix ? new Date(nextResetUnix * 1000).toISOString() : (typeof raw.next_reset_at === 'string' ? raw.next_reset_at : null),
    billing_period: typeof raw.billing_period === 'string' ? raw.billing_period : '',
    can_extend: Boolean(raw.can_extend),
    allowed_to_extend: Boolean(raw.allowed_to_extend),
    auth_invalid: Boolean(raw.auth_invalid),
    permission_limited: Boolean(raw.permission_limited),
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
  };
}

export function normalizeOAuth(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const accessToken = String(raw.access_token ?? raw.accessToken ?? '').trim();
  const refreshToken = String(raw.refresh_token ?? raw.refreshToken ?? '').trim();
  if (!accessToken && !refreshToken) return null;
  let expiresAt = null;
  try {
    const rawExp = raw.expires_at ?? raw.expiresAt ?? null;
    if (rawExp) expiresAt = parseExpiresAt(rawExp);
  } catch { expiresAt = null; }
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: String(raw.token_type ?? raw.tokenType ?? 'Bearer').trim() || 'Bearer',
    scope: String(raw.scope || '').trim(),
    expires_at: expiresAt,
    client_id: String(raw.client_id ?? raw.clientId ?? '').trim(),
    obtained_at: typeof raw.obtained_at === 'string' && raw.obtained_at ? raw.obtained_at : null,
    invalid: Boolean(raw.invalid),
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
  };
}

export function isDefaultAccountLabel(value) {
  const s = String(value || '').trim();
  if (!s) return true;
  return /^(待授权账户|未命名账户|ElevenLabs 账户|MCP 账户|默认账户|账户)(\s*\d+)?$/i.test(s);
}

export function validateHy2Outbound(n) {
  if (!n || typeof n !== 'object' || n.type !== 'hysteria2') {
    throw new Error('仅支持 HY2（hysteria2）节点');
  }
  if (typeof n.server !== 'string' || !n.server.trim() || /[\s/@?#]/.test(n.server)) {
    throw new Error('HY2 服务器地址无效，请只填写主机名或 IP');
  }
  if (!Number.isInteger(n.server_port) || n.server_port < 1 || n.server_port > 65535) {
    throw new Error('HY2 端口必须为 1–65535');
  }
  if (typeof n.password !== 'string' || !n.password) {
    throw new Error('HY2 密码不能为空');
  }
  if (n.detour) {
    throw new Error('暂不支持依赖其他出站的链式节点');
  }
  if (!n.tls || n.tls.enabled !== true) {
    throw new Error('HY2 必须启用 TLS');
  }
  if (n.tls.insecure !== undefined && typeof n.tls.insecure !== 'boolean') {
    throw new Error('TLS insecure 必须是 true 或 false');
  }
  if (n.obfs && (n.obfs.type !== 'salamander' || typeof n.obfs.password !== 'string' || !n.obfs.password)) {
    throw new Error('HY2 混淆需要 salamander 和非空密码');
  }
  return { ...n, tag: 'proxy-out' };
}

export function extractHy2ProxyNodes(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('请拖入或选择 HY2 JSON 配置文件');
  if (text.length > 900000) throw new Error('代理配置过大');
  if (!text.startsWith('{') && !text.startsWith('[')) {
    throw new Error('仅支持导入 HY2 JSON 配置（.json 文件）');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(e instanceof SyntaxError ? 'JSON 格式不完整或有语法错误' : e.message);
  }
  const nodes = Array.isArray(data) ? data : (Array.isArray(data?.outbounds) ? data.outbounds : [data]);
  const byTag = new Map(nodes.filter(n => typeof n?.tag === 'string').map(n => [n.tag, n]));
  const isHy2 = n => n && n.type === 'hysteria2';
  const selectors = nodes.filter(n => n && ['selector', 'urltest'].includes(n.type) && Array.isArray(n.outbounds));

  const expand = (tag, seen = new Set()) => {
    if (seen.has(tag)) return [];
    const node = byTag.get(tag);
    if (!node) return [];
    if (isHy2(node)) return [{ node, path: [node.tag || tag] }];
    if (!['selector', 'urltest'].includes(node.type) || !Array.isArray(node.outbounds)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(tag);
    return node.outbounds.flatMap(child => expand(child, nextSeen).map(entry => ({ ...entry, path: [node.tag || tag, ...entry.path] })));
  };

  let candidates;
  if (selectors.length) {
    candidates = selectors.flatMap(group => {
      const entries = group.outbounds.flatMap(tag => expand(tag).map(entry => ({ ...entry, group })));
      const defaultTag = typeof group.default === 'string' ? group.default : '';
      if (defaultTag) {
        entries.sort((a, b) => Number(b.path.includes(defaultTag) || b.node.tag === defaultTag) - Number(a.path.includes(defaultTag) || a.node.tag === defaultTag));
      }
      return entries;
    });
    if (!candidates.length) {
      candidates = nodes.filter(isHy2).map(node => ({ node, path: [node.tag || `${node.server}:${node.server_port}`] }));
    }
  } else {
    candidates = nodes.filter(isHy2).map(node => ({ node, path: [node.tag || `${node.server}:${node.server_port}`] }));
  }

  const seenKey = new Set();
  const deduped = [];
  for (const entry of candidates) {
    const n = entry.node;
    const key = `${n.server || ''}|${n.server_port || ''}|${n.tag || ''}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    deduped.push(entry);
  }
  if (!deduped.length) throw new Error('JSON 中未找到可用的 HY2（hysteria2）节点');

  return deduped.map(({ node: n }, index) => {
    const outbound = validateHy2Outbound(n);
    const rawTag = String(n.tag || '').trim();
    const endpoint = `${outbound.server}:${outbound.server_port}`;
    const label = rawTag && rawTag !== 'proxy-out' ? rawTag : endpoint;
    const name = rawTag && rawTag !== 'proxy-out' && !rawTag.includes(outbound.server)
      ? `${rawTag} (${endpoint})`
      : endpoint;
    return {
      name,
      label,
      server: outbound.server,
      serverPort: outbound.server_port,
      outbound,
      value: JSON.stringify(outbound),
      default: index === 0,
    };
  });
}

export function normalizeAccountProxy(raw, { strict = true } = {}) {
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    if (typeof raw === 'string') {
      const nodes = extractHy2ProxyNodes(raw);
      return {
        label: nodes[0].label,
        enabled: true,
        outbound: nodes[0].outbound,
      };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      if (strict) throw new Error('代理配置格式无效，请导入 HY2 JSON');
      return null;
    }
    if (raw.json && typeof raw.json === 'string') {
      const nodes = extractHy2ProxyNodes(raw.json);
      return {
        label: String(raw.label || nodes[0].label).trim() || nodes[0].label,
        enabled: raw.enabled !== false,
        outbound: nodes[0].outbound,
      };
    }
    if (raw.outbound && typeof raw.outbound === 'object') {
      const outbound = validateHy2Outbound(raw.outbound);
      const endpoint = `${outbound.server}:${outbound.server_port}`;
      const rawTag = String(raw.outbound.tag || '').trim();
      const fallbackLabel = rawTag && rawTag !== 'proxy-out' ? rawTag : endpoint;
      return {
        label: String(raw.label || fallbackLabel).trim() || fallbackLabel,
        enabled: raw.enabled !== false,
        outbound,
      };
    }
    if (raw.type === 'hysteria2' || Array.isArray(raw.outbounds)) {
      const nodes = extractHy2ProxyNodes(JSON.stringify(raw));
      return {
        label: String(raw.label || nodes[0].label).trim() || nodes[0].label,
        enabled: raw.enabled !== false,
        outbound: nodes[0].outbound,
      };
    }
    if (strict) throw new Error('仅支持 HY2 JSON 代理配置');
    return null;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}

export function sanitizeProxyView(proxy) {
  if (!proxy?.outbound) {
    return {
      configured: false,
      enabled: true,
      type: '',
      label: '',
      server: '',
      serverPort: null,
    };
  }
  const ob = proxy.outbound;
  const endpoint = `${ob.server}:${ob.server_port}`;
  return {
    configured: true,
    enabled: proxy.enabled !== false,
    type: 'hysteria2',
    label: String(proxy.label || endpoint),
    server: ob.server,
    serverPort: ob.server_port,
  };
}

function normalizeAccount(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const apiKey = String(raw.api_key ?? raw.apiKey ?? raw.key ?? '').trim();
  const oauth = normalizeOAuth(raw.oauth);
  const proxy = normalizeAccountProxy(raw.proxy, { strict: true });
  const hasId = Boolean(String(raw.id || '').trim());
  const isShell = !apiKey && !oauth;
  if (isShell && !hasId && !proxy && !raw.label && !raw.name) return null;
  const id = String(raw.id || '').trim() || `el_${crypto.randomBytes(4).toString('hex')}`;
  const defaultLabel = isShell ? (index > 0 ? `待授权账户 ${index + 1}` : '待授权账户') : `账户 ${index + 1}`;
  const label = String(raw.label ?? raw.name ?? '').trim() || defaultLabel;
  let expiresAt = null;
  try { expiresAt = parseExpiresAt(raw.expires_at ?? raw.expiresAt ?? null); } catch { expiresAt = null; }
  return {
    id,
    label,
    api_key: apiKey,
    oauth,
    proxy,
    enabled: raw.enabled !== false,
    expires_at: expiresAt,
    quota: normalizeQuota(raw.quota),
  };
}

export function readRawConfig(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      mode: DEFAULT_MODE,
      base_url: DEFAULT_BASE_URL,
      mcp_url: DEFAULT_MCP_URL,
      mcp_client_id: '',
      accounts: [],
    };
  }
  const text = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`ElevenLabs 配置文件 JSON 格式无效：${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ElevenLabs 配置格式无效');
  }
  const mode = normalizeMode(parsed.mode || DEFAULT_MODE);
  const baseUrl = normalizeBaseUrl(parsed.base_url || parsed.baseUrl || DEFAULT_BASE_URL);
  const mcpUrl = normalizeMcpUrl(parsed.mcp_url || parsed.mcpUrl || DEFAULT_MCP_URL);
  const mcpClientId = String(parsed.mcp_client_id || parsed.mcpClientId || '').trim();
  const accounts = [];
  const seenKeys = new Set();
  const seenIds = new Set();

  if (Array.isArray(parsed.accounts)) {
    for (let i = 0; i < parsed.accounts.length; i++) {
      const normalized = normalizeAccount(parsed.accounts[i], accounts.length);
      if (!normalized) continue;
      if (normalized.api_key && seenKeys.has(normalized.api_key)) continue;
      if (seenIds.has(normalized.id)) continue;
      if (normalized.api_key) seenKeys.add(normalized.api_key);
      seenIds.add(normalized.id);
      accounts.push(normalized);
    }
  } else if (parsed.api_key || parsed.apiKey || parsed.oauth) {
    const single = normalizeAccount({
      id: parsed.id || 'el_default',
      label: parsed.label || '默认账户',
      api_key: parsed.api_key || parsed.apiKey,
      oauth: parsed.oauth,
      proxy: parsed.proxy,
      enabled: parsed.enabled !== false,
      expires_at: parsed.expires_at ?? parsed.expiresAt ?? null,
      quota: parsed.quota,
    }, 0);
    if (single) accounts.push(single);
  }
  return { mode, base_url: baseUrl, mcp_url: mcpUrl, mcp_client_id: mcpClientId, accounts };
}

export function writeRawConfig(filePath, config) {
  const payload = {
    mode: normalizeMode(config?.mode || DEFAULT_MODE),
    base_url: normalizeBaseUrl(config?.base_url || DEFAULT_BASE_URL),
    mcp_url: normalizeMcpUrl(config?.mcp_url || DEFAULT_MCP_URL),
    mcp_client_id: String(config?.mcp_client_id || '').trim(),
    accounts: Array.isArray(config?.accounts) ? config.accounts : [],
  };
  writeAtomicJson(filePath, payload);
  return payload;
}

export function resolveAccountStore({ env = process.env, configPath } = {}) {
  const filePath = configPath || getElevenLabsConfigPath(env);
  const fileConfig = readRawConfig(filePath);
  const mode = normalizeMode(env.ELEVENLABS_MODE || fileConfig.mode || DEFAULT_MODE);
  const baseUrl = normalizeBaseUrl(env.ELEVENLABS_BASE_URL || fileConfig.base_url || DEFAULT_BASE_URL);
  const mcpUrl = normalizeMcpUrl(env.ELEVENLABS_MCP_URL || fileConfig.mcp_url || DEFAULT_MCP_URL);
  const mcpClientId = String(env.ELEVENLABS_MCP_CLIENT_ID || fileConfig.mcp_client_id || '').trim();
  const oauthTokenUrl = String(env.ELEVENLABS_OAUTH_TOKEN_URL || DEFAULT_OAUTH_TOKEN_URL).trim();

  if (fileConfig.accounts.length > 0) {
    return {
      configPath: filePath,
      mode,
      baseUrl,
      mcpUrl,
      mcpClientId,
      oauthTokenUrl,
      source: 'file',
      accounts: fileConfig.accounts,
    };
  }
  const envKey = String(env.ELEVENLABS_API_KEY || '').trim();
  const envBearer = String(env.ELEVENLABS_MCP_TOKEN || '').trim();
  if (envKey || envBearer) {
    return {
      configPath: filePath,
      mode,
      baseUrl: normalizeBaseUrl(env.ELEVENLABS_BASE_URL || DEFAULT_BASE_URL),
      mcpUrl,
      mcpClientId,
      oauthTokenUrl,
      source: 'env',
      accounts: [{
        id: 'env_default',
        label: '环境变量账户',
        api_key: envKey,
        oauth: envBearer ? normalizeOAuth({ access_token: envBearer }) : null,
        enabled: true,
        expires_at: null,
        quota: null,
      }],
    };
  }
  return {
    configPath: filePath,
    mode,
    baseUrl,
    mcpUrl,
    mcpClientId,
    oauthTokenUrl,
    source: 'none',
    accounts: [],
  };
}

export function evaluateAccount(account, { mode = DEFAULT_MODE, now = Date.now(), requiredChars = 1 } = {}) {
  const effectiveMode = normalizeMode(mode);
  const quota = account?.quota || null;
  const oauth = account?.oauth || null;
  const enabled = account?.enabled !== false;
  const proxy = account?.proxy?.outbound ? account.proxy : null;
  const hasProxy = Boolean(proxy);
  const proxyEnabled = hasProxy ? proxy.enabled !== false : true;
  const proxyDisabled = hasProxy && !proxyEnabled;
  const hasApiKey = Boolean(String(account?.api_key || '').trim());
  const hasOAuth = Boolean(oauth && (oauth.access_token || oauth.refresh_token));
  const oauthAccessExpMs = parseExpiresAtMs(oauth?.expires_at);
  const oauthTokenExpired = Boolean(hasOAuth && !oauth.refresh_token && oauthAccessExpMs !== null && oauthAccessExpMs <= now);
  const oauthInvalid = Boolean(oauth?.invalid) || oauthTokenExpired;

  const manualExpiresMs = parseExpiresAtMs(account?.expires_at);
  const resetMs = Number.isFinite(quota?.next_reset_unix) && quota.next_reset_unix > 0
    ? quota.next_reset_unix * 1000
    : null;

  let effectiveExpiresMs = null;
  let effectiveExpiresSource = null;
  if (manualExpiresMs !== null && resetMs !== null) {
    if (manualExpiresMs <= resetMs) {
      effectiveExpiresMs = manualExpiresMs;
      effectiveExpiresSource = 'manual';
    } else {
      effectiveExpiresMs = resetMs;
      effectiveExpiresSource = 'subscription';
    }
  } else if (manualExpiresMs !== null) {
    effectiveExpiresMs = manualExpiresMs;
    effectiveExpiresSource = 'manual';
  } else if (resetMs !== null) {
    effectiveExpiresMs = resetMs;
    effectiveExpiresSource = 'subscription';
  }

  const subStatus = String(quota?.status || '').toLowerCase();
  const apiKeyInvalid = Boolean(quota?.auth_invalid);
  const authInvalid = effectiveMode === 'mcp' ? oauthInvalid : apiKeyInvalid;
  const manualExpired = manualExpiresMs !== null && manualExpiresMs <= now;
  const statusExpired = EXPIRED_SUBSCRIPTION_STATUSES.has(subStatus);
  const canceledExpired = subStatus === 'canceled' && resetMs !== null && resetMs <= now;
  const expired = authInvalid || manualExpired || statusExpired || canceledExpired;

  const missingCredential = effectiveMode === 'mcp' ? !hasOAuth : !hasApiKey;

  let expiredReason = '';
  if (effectiveMode === 'mcp' && oauthInvalid) {
    expiredReason = oauth?.error || (oauthTokenExpired ? 'MCP OAuth Token 已过期，请重新授权' : 'MCP OAuth 授权已失效');
  } else if (effectiveMode === 'api' && apiKeyInvalid) {
    expiredReason = quota?.error || 'API Key 无效或已失效';
  } else if (manualExpired) {
    expiredReason = '已过设定到期时间';
  } else if (statusExpired) {
    expiredReason = `订阅已失效（${quota?.status}）`;
  } else if (canceledExpired) {
    expiredReason = '订阅已取消且周期已结束';
  }

  const remaining = Number.isFinite(quota?.remaining)
    ? Math.max(0, quota.remaining)
    : (Number.isFinite(quota?.character_limit) && Number.isFinite(quota?.character_count)
      ? Math.max(0, quota.character_limit - quota.character_count)
      : null);
  const allowedToExtend = Boolean(quota?.allowed_to_extend);
  const exhausted = remaining !== null && remaining <= 0 && !allowedToExtend;
  const insufficient = remaining !== null && remaining < requiredChars && !allowedToExtend;
  const usesOverage = remaining !== null && remaining < requiredChars && allowedToExtend;

  const usable = enabled && !proxyDisabled && !missingCredential && !expired && !insufficient;
  const daysUntilExpiry = effectiveExpiresMs !== null
    ? Math.ceil((effectiveExpiresMs - now) / (24 * 60 * 60 * 1000))
    : null;

  const subscriptionExpired = manualExpired || statusExpired || canceledExpired;
  let state = 'ready';
  let statusText = '可用';
  if (!enabled) {
    state = 'disabled';
    statusText = '已停用';
  } else if (proxyDisabled) {
    state = 'proxy_disabled';
    statusText = '代理已停';
  } else if (subscriptionExpired) {
    state = 'expired';
    statusText = '已过期';
  } else if (missingCredential) {
    state = effectiveMode === 'mcp' ? 'missing_oauth' : 'missing_api_key';
    statusText = effectiveMode === 'mcp' ? (!hasProxy && !hasApiKey ? '待配代理' : '待授权') : '未配 API Key';
  } else if (authInvalid) {
    state = 'invalid';
    statusText = effectiveMode === 'mcp' ? 'MCP 授权失效' : 'Key 无效';
  } else if (exhausted) {
    state = 'exhausted';
    statusText = '额度耗尽';
  } else if (insufficient) {
    state = 'insufficient';
    statusText = '额度不足';
  } else if (usesOverage) {
    state = 'overage';
    statusText = '超额计费';
  } else if (!quota?.checked_at) {
    state = 'unverified';
    statusText = '待自省';
  } else if (quota?.permission_limited) {
    state = 'ready';
    statusText = effectiveMode === 'mcp' ? 'MCP 可用' : '可用（受限 Key）';
  }

  return {
    account,
    mode: effectiveMode,
    enabled,
    hasProxy,
    proxyEnabled,
    proxyDisabled,
    hasApiKey,
    hasOAuth,
    missingCredential,
    usable,
    expired,
    authInvalid,
    oauthInvalid,
    apiKeyInvalid,
    expiredReason,
    exhausted,
    insufficient,
    usesOverage,
    remaining,
    limit: Number.isFinite(quota?.character_limit) ? quota.character_limit : null,
    used: Number.isFinite(quota?.character_count) ? quota.character_count : null,
    effectiveExpiresMs,
    effectiveExpiresAt: effectiveExpiresMs !== null ? new Date(effectiveExpiresMs).toISOString() : null,
    effectiveExpiresSource,
    daysUntilExpiry,
    state,
    statusText,
  };
}

export function rankAccounts(accounts, { mode = DEFAULT_MODE, now = Date.now(), requiredChars = 1 } = {}) {
  const evaluated = accounts.map((account, index) => ({
    ...evaluateAccount(account, { mode, now, requiredChars }),
    index,
  }));

  evaluated.sort((a, b) => {
    // 1. Usable accounts first.
    if (a.usable !== b.usable) return a.usable ? -1 : 1;

    if (a.usable && b.usable) {
      // 2. Included quota before PAYG overage.
      if (a.usesOverage !== b.usesOverage) return a.usesOverage ? 1 : -1;
      // 3. Earliest expiry / reset time first (known expiry before unknown).
      const aHasExp = a.effectiveExpiresMs !== null;
      const bHasExp = b.effectiveExpiresMs !== null;
      if (aHasExp !== bHasExp) return aHasExp ? -1 : 1;
      if (aHasExp && bHasExp && a.effectiveExpiresMs !== b.effectiveExpiresMs) {
        return a.effectiveExpiresMs - b.effectiveExpiresMs;
      }
      // 4. Smaller remaining credits first (drain expiring/smaller balances cleanly).
      const aHasRem = a.remaining !== null;
      const bHasRem = b.remaining !== null;
      if (aHasRem !== bHasRem) return aHasRem ? -1 : 1;
      if (aHasRem && bHasRem && a.remaining !== b.remaining) {
        return a.remaining - b.remaining;
      }
      return a.index - b.index;
    }

    // Ordering for non-usable accounts: missing credential for current mode -> exhausted -> expired/invalid -> disabled.
    const rankUnusable = item => {
      if (!item.enabled) return 4;
      if (item.expired) return 3;
      if (item.missingCredential) return 2;
      return 1;
    };
    const ra = rankUnusable(a);
    const rb = rankUnusable(b);
    if (ra !== rb) return ra - rb;
    if (a.effectiveExpiresMs !== null && b.effectiveExpiresMs !== null && a.effectiveExpiresMs !== b.effectiveExpiresMs) {
      return a.effectiveExpiresMs - b.effectiveExpiresMs;
    }
    return a.index - b.index;
  });

  let priority = 0;
  return evaluated.map(item => ({
    ...item,
    priorityRank: item.usable ? ++priority : null,
  }));
}

export function needsQuotaRefresh(account, { now = Date.now(), staleMs = DEFAULT_STALE_MS } = {}) {
  if (!account || account.enabled === false) return false;
  if (!account.api_key && !(account.oauth?.access_token || account.oauth?.refresh_token)) return false;
  const quota = account.quota;
  if (!quota || !quota.checked_at) return true;
  if (quota.auth_invalid && !(account.oauth?.access_token || account.oauth?.refresh_token)) return false;
  if (quota.error && !quota.permission_limited) return true;
  const checkedMs = Date.parse(quota.checked_at);
  if (!Number.isFinite(checkedMs) || (now - checkedMs) >= staleMs) return true;
  if (Number.isFinite(quota.next_reset_unix) && quota.next_reset_unix > 0) {
    const resetMs = quota.next_reset_unix * 1000;
    if (resetMs <= now && checkedMs < resetMs) return true;
  }
  return false;
}

export async function parseElevenLabsErrorBody(resp) {
  let raw = '';
  try { raw = await resp.text(); } catch { raw = ''; }
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  const detail = parsed?.detail ?? parsed;
  const code = typeof detail === 'object' && detail
    ? String(detail.status || detail.code || detail.type || parsed?.error || '').trim().toLowerCase()
    : '';
  const message = typeof detail === 'object' && detail
    ? String(detail.message || detail.error || parsed?.error_description || raw || '').trim()
    : String(detail || raw || '').trim();
  return { code, message: message.slice(0, 240), raw: raw.slice(0, 240), detail };
}

export function classifyApiError(status, parsed) {
  const code = String(parsed?.code || '').toLowerCase();
  const msg = String(parsed?.message || '').toLowerCase();

  if (
    status === 402
    || code === 'quota_exceeded'
    || code === 'character_limit_exceeded'
    || msg.includes('quota')
    || msg.includes('exceeds your quota')
    || msg.includes('insufficient credits')
    || msg.includes('not enough credits')
  ) {
    return { kind: 'quota_exceeded', accountFault: true, retryable: true };
  }
  if (
    code === 'missing_permissions'
    || code === 'authorization_error'
    || msg.includes('missing_permissions')
    || msg.includes('missing the permission')
  ) {
    return { kind: 'missing_permissions', accountFault: true, retryable: true };
  }
  if (
    status === 401
    || code === 'invalid_api_key'
    || code === 'invalid_token'
    || code === 'detected_unusual_activity'
    || msg.includes('invalid api key')
    || msg.includes('invalid_api_key')
    || msg.includes('oauth bearer token required')
  ) {
    return { kind: 'auth_invalid', accountFault: true, retryable: true };
  }
  if (status === 403) {
    return { kind: 'forbidden', accountFault: true, retryable: true };
  }
  if (
    status === 429
    || code === 'too_many_concurrent_requests'
    || code === 'system_busy'
    || code === 'rate_limit_exceeded'
  ) {
    return { kind: 'rate_limited', accountFault: true, retryable: true };
  }
  if (
    code === 'voice_not_found'
    || (status === 404 && msg.includes('voice'))
  ) {
    return { kind: 'voice_not_found', accountFault: true, retryable: true };
  }
  return { kind: 'request_error', accountFault: false, retryable: false };
}

export async function refreshAccountOAuthToken(account, {
  tokenUrl = DEFAULT_OAUTH_TOKEN_URL,
  defaultClientId = DEFAULT_MCP_CLIENT_ID,
  fetchImpl = fetch,
  now = Date.now(),
  timeoutMs = 15000,
} = {}) {
  const oauth = account?.oauth;
  if (!oauth?.refresh_token) {
    throw new ElevenLabsError('该账户缺少 MCP OAuth refresh_token，请重新授权', {
      status: 401,
      code: 'oauth_invalid',
      accountId: account?.id || '',
      accountLabel: account?.label || '',
      accountFault: true,
      retryable: true,
    });
  }
  const clientId = oauth.client_id || defaultClientId;
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: oauth.refresh_token,
    client_id: clientId,
  });

  let resp;
  try {
    resp = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ElevenLabsError(`刷新 MCP OAuth Token 网络失败：${error?.message || String(error)}`, {
      status: 502,
      code: 'network_error',
      accountId: account.id,
      accountLabel: account.label,
      accountFault: true,
      retryable: true,
    });
  }

  if (!resp.ok) {
    const parsed = await parseElevenLabsErrorBody(resp);
    const permanent = resp.status === 400 || resp.status === 401 || parsed.code === 'invalid_grant';
    if (permanent) {
      account.oauth = {
        ...oauth,
        invalid: true,
        error: parsed.message || `MCP OAuth 刷新失败（HTTP ${resp.status}），请重新授权`,
      };
    }
    throw new ElevenLabsError(parsed.message || `MCP OAuth 刷新失败（HTTP ${resp.status}）`, {
      status: resp.status,
      code: permanent ? 'oauth_invalid' : 'token_refresh_failed',
      accountId: account.id,
      accountLabel: account.label,
      accountFault: true,
      retryable: true,
    });
  }

  const data = await resp.json();
  const accessToken = String(data.access_token || '').trim();
  if (!accessToken) {
    throw new ElevenLabsError('OAuth 令牌响应缺少 access_token', {
      status: 502,
      code: 'oauth_invalid',
      accountId: account.id,
      accountLabel: account.label,
      accountFault: true,
      retryable: true,
    });
  }
  const expiresIn = Number(data.expires_in);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0
    ? new Date(now + expiresIn * 1000).toISOString()
    : oauth.expires_at;

  account.oauth = normalizeOAuth({
    ...oauth,
    access_token: accessToken,
    refresh_token: String(data.refresh_token || '').trim() || oauth.refresh_token,
    token_type: data.token_type || oauth.token_type || 'Bearer',
    scope: data.scope || oauth.scope || '',
    expires_at: expiresAt,
    client_id: clientId,
    obtained_at: new Date(now).toISOString(),
    invalid: false,
    error: null,
  });
  return account.oauth;
}

export async function ensureFreshOAuthToken(account, {
  tokenUrl = DEFAULT_OAUTH_TOKEN_URL,
  defaultClientId = DEFAULT_MCP_CLIENT_ID,
  fetchImpl = fetch,
  now = Date.now(),
  forceRefresh = false,
  skewMs = 60 * 1000,
} = {}) {
  const oauth = account?.oauth;
  if (!oauth || (!oauth.access_token && !oauth.refresh_token)) {
    throw new ElevenLabsError(`账户「${account?.label || ''}」尚未完成 MCP OAuth 授权`, {
      status: 401,
      code: 'missing_oauth',
      accountId: account?.id || '',
      accountLabel: account?.label || '',
      accountFault: true,
      retryable: true,
    });
  }
  const expMs = parseExpiresAtMs(oauth.expires_at);
  const needsRefresh = forceRefresh || !oauth.access_token || (expMs !== null && expMs - now <= skewMs);
  if (needsRefresh && oauth.refresh_token) {
    const updated = await refreshAccountOAuthToken(account, { tokenUrl, defaultClientId, fetchImpl, now });
    return { token: updated.access_token, refreshed: true };
  }
  if (!oauth.access_token || (expMs !== null && expMs <= now)) {
    account.oauth = { ...oauth, invalid: true, error: 'MCP OAuth Token 已过期，请重新授权' };
    throw new ElevenLabsError('MCP OAuth Token 已过期，请重新授权', {
      status: 401,
      code: 'oauth_invalid',
      accountId: account.id,
      accountLabel: account.label,
      accountFault: true,
      retryable: true,
    });
  }
  return { token: oauth.access_token, refreshed: false };
}

async function parseMcpHttpResponse(resp, expectedId) {
  const ct = String(resp.headers?.get?.('content-type') || '').toLowerCase();
  const raw = await resp.text();
  if (!raw.trim()) return null;
  if (ct.includes('text/event-stream')) {
    const events = [];
    for (const block of raw.split(/\r?\n\r?\n/)) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      const joined = dataLines.join('\n').trim();
      if (!joined || joined === '[DONE]') continue;
      try { events.push(JSON.parse(joined)); } catch { /* ignore non-JSON SSE chunks */ }
    }
    if (expectedId !== undefined) {
      const matched = events.find(ev => ev && ev.id === expectedId);
      if (matched) return matched;
    }
    return events.at(-1) || null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

export async function mcpSessionRequest({
  mcpUrl = DEFAULT_MCP_URL,
  accessToken,
  sessionId = '',
  method,
  params = {},
  id = 1,
  fetchImpl = fetch,
  timeoutMs = 60000,
}) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;

  const payload = id === null
    ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
    : { jsonrpc: '2.0', id, method, params };

  const resp = await fetchImpl(normalizeMcpUrl(mcpUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!resp.ok) {
    const parsed = await parseElevenLabsErrorBody(resp);
    const classified = classifyApiError(resp.status, parsed);
    throw new ElevenLabsError(
      `ElevenLabs MCP 请求失败（HTTP ${resp.status}${parsed.message ? `: ${parsed.message}` : ''}）`,
      {
        status: resp.status,
        code: classified.kind === 'auth_invalid' ? 'oauth_invalid' : classified.kind,
        retryable: classified.retryable,
        accountFault: classified.accountFault,
        detail: parsed.detail,
      },
    );
  }

  const nextSessionId = resp.headers?.get?.('mcp-session-id') || sessionId;
  if (id === null || resp.status === 202) {
    return { sessionId: nextSessionId, result: null };
  }
  const msg = await parseMcpHttpResponse(resp, id);
  if (msg?.error) {
    const errMsg = String(msg.error.message || JSON.stringify(msg.error));
    const classified = classifyApiError(0, { code: String(msg.error.code || ''), message: errMsg });
    throw new ElevenLabsError(`ElevenLabs MCP 错误：${errMsg}`, {
      status: 400,
      code: classified.kind,
      retryable: classified.retryable,
      accountFault: classified.accountFault,
      detail: msg.error,
    });
  }
  return { sessionId: nextSessionId, result: msg?.result ?? msg };
}

export async function openMcpSession({ mcpUrl = DEFAULT_MCP_URL, accessToken, fetchImpl = fetch, timeoutMs = 20000 }) {
  const init = await mcpSessionRequest({
    mcpUrl,
    accessToken,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'fox-cli', version: '1.0.0' },
    },
    id: 1,
    fetchImpl,
    timeoutMs,
  });
  // Best-effort initialized notification
  try {
    await mcpSessionRequest({
      mcpUrl,
      accessToken,
      sessionId: init.sessionId,
      method: 'notifications/initialized',
      params: {},
      id: null,
      fetchImpl,
      timeoutMs: 5000,
    });
  } catch { /* ignore notification errors */ }
  return { sessionId: init.sessionId, serverInfo: init.result?.serverInfo || null, capabilities: init.result?.capabilities || {} };
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function waitForLoopbackPort(port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let timer = null;
    let socket = null;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket?.destroy();
      if (err) reject(err);
      else resolve();
    };
    const probe = () => {
      if (settled) return;
      socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => finish());
      socket.once('error', () => {
        socket.destroy();
        if (settled) return;
        if (Date.now() >= deadline) finish(new Error('sing-box 本地代理启动超时'));
        else timer = setTimeout(probe, 120);
      });
    };
    probe();
  });
}

function readManagedSingboxPath(dataDir) {
  if (!dataDir) return '';
  try {
    const versionsFile = path.join(dataDir, 'runtimes', 'versions.json');
    if (!fs.existsSync(versionsFile)) return '';
    const records = JSON.parse(fs.readFileSync(versionsFile, 'utf8'));
    const rec = records?.['sing-box'];
    const current = String(rec?.current || '').trim();
    if (!current) return '';
    const exeName = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box';
    const candidate = path.join(dataDir, 'runtimes', 'sing-box', current, exeName);
    if (fs.existsSync(candidate)) return candidate;
  } catch { /* ignore */ }
  return '';
}

export function resolveSingboxBinary({ singboxPath = '', env = process.env } = {}) {
  const direct = String(singboxPath || env?.ELEVENLABS_SINGBOX_BIN || '').trim();
  if (direct && fs.existsSync(direct)) return direct;

  const dataDirs = [];
  if (env?.FOX_CLI_DATA_DIR) dataDirs.push(String(env.FOX_CLI_DATA_DIR));
  const home = os.homedir();
  dataDirs.push(path.join(home, '.fox-cli-manager'));
  // When running inside a Fox profile HOME (e.g. ~/.fox-cli-manager/profiles/<id>), walk up to .fox-cli-manager.
  const profileMarker = `${path.sep}.fox-cli-manager${path.sep}profiles${path.sep}`;
  const markerIdx = home.indexOf(profileMarker);
  if (markerIdx >= 0) {
    dataDirs.push(home.slice(0, markerIdx + `${path.sep}.fox-cli-manager`.length));
  }
  if (env?.USERPROFILE) {
    dataDirs.push(path.join(env.USERPROFILE, '.fox-cli-manager'));
  }
  for (const dir of dataDirs) {
    const managed = readManagedSingboxPath(dir);
    if (managed) return managed;
  }

  const exeNames = process.platform === 'win32' ? ['sing-box.exe', 'sing-box'] : ['sing-box'];
  const pathEnv = String(env?.PATH || process.env.PATH || '');
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const exe of exeNames) {
      const full = path.join(dir, exe);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch { /* ignore */ }
    }
  }
  return '';
}

function sanitizeSingboxError(stderr, outbound) {
  let msg = String(stderr || '').trim();
  if (outbound?.password) msg = msg.replaceAll(outbound.password, '***');
  if (outbound?.obfs?.password) msg = msg.replaceAll(outbound.obfs.password, '***');
  return msg;
}

export async function checkHy2ProxyConfig(outbound, { singboxPath = '', env = process.env, tempDir = '' } = {}) {
  const valid = validateHy2Outbound(outbound);
  const binary = resolveSingboxBinary({ singboxPath, env });
  if (!binary) {
    throw new Error('未找到 sing-box，无法校验和启用代理（已阻止直连）');
  }
  const dir = tempDir || path.join(os.tmpdir(), 'fox-elevenlabs-proxies');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cfgPath = path.join(dir, `check.${process.pid}.${crypto.randomBytes(4).toString('hex')}.json`);
  const cfg = { outbounds: [valid], route: { final: 'proxy-out' } };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg), { encoding: 'utf8', mode: 0o600 });
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(binary, ['check', '-c', cfgPath], {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new Error('sing-box 代理配置校验超时'));
      }, 15000);
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      child.once('error', err => {
        clearTimeout(timer);
        reject(new Error(`无法运行 sing-box 校验代理：${err.message}`));
      });
      child.once('exit', code => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`sing-box 配置校验失败：${sanitizeSingboxError(stderr, valid) || `退出码 ${code}`}`));
      });
    });
  } finally {
    try { fs.unlinkSync(cfgPath); } catch { /* ignore */ }
  }
  return valid;
}

function serializeRequestBody(body) {
  if (body === undefined || body === null) return null;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  return Buffer.from(String(body), 'utf8');
}

function normalizeRequestHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders) return out;
  if (typeof rawHeaders.forEach === 'function') {
    rawHeaders.forEach((value, key) => { out[key] = value; });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const [k, v] of rawHeaders) {
      if (k !== undefined && v !== undefined) out[k] = String(v);
    }
    return out;
  }
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

export function createHttpProxyFetch(proxyUrl) {
  const proxy = new URL(proxyUrl);
  const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
  const proxyAuth = proxy.username || proxy.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : '';

  async function doFetch(urlInput, init = {}, redirects = 0) {
    const target = new URL(String(urlInput));
    const method = String(init.method || 'GET').toUpperCase();
    const headers = normalizeRequestHeaders(init.headers);
    const bodyBuf = serializeRequestBody(init.body);
    const signal = init.signal || null;

    if (signal?.aborted) {
      throw signal.reason || new DOMException('The operation was aborted.', 'AbortError');
    }

    if (bodyBuf && !Object.keys(headers).some(k => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(bodyBuf.length);
    }
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'host')) {
      headers.Host = target.host;
    }

    const rawRes = await new Promise((resolve, reject) => {
      let settled = false;
      let tunnel = null;
      let req = null;
      let sock = null;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (err) {
          req?.destroy();
          sock?.destroy();
          tunnel?.destroy();
          reject(err);
        } else {
          resolve(val);
        }
      };
      const onAbort = () => {
        done(signal?.reason || new DOMException('The operation was aborted.', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const onResponse = (response) => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.once('error', err => done(err));
        response.once('end', () => {
          done(null, {
            status: response.statusCode || 502,
            statusText: response.statusMessage || '',
            headers: response.headers || {},
            body: Buffer.concat(chunks),
          });
        });
      };

      if (target.protocol === 'http:') {
        const reqHeaders = { ...headers };
        if (proxyAuth) reqHeaders['Proxy-Authorization'] = proxyAuth;
        req = http.request({
          hostname: proxyHost,
          port: proxyPort,
          method,
          path: target.href,
          headers: reqHeaders,
        }, onResponse);
        req.once('error', err => done(err));
        if (bodyBuf) req.write(bodyBuf);
        req.end();
        return;
      }

      if (target.protocol !== 'https:') {
        done(new Error(`代理不支持协议：${target.protocol}`));
        return;
      }

      const rawHost = target.hostname.replace(/^\[|\]$/g, '');
      const targetPort = Number(target.port || 443);
      const connectAuthority = rawHost.includes(':') ? `[${rawHost}]:${targetPort}` : `${rawHost}:${targetPort}`;
      const connectHeaders = { Host: connectAuthority };
      if (proxyAuth) connectHeaders['Proxy-Authorization'] = proxyAuth;

      tunnel = http.request({
        hostname: proxyHost,
        port: proxyPort,
        method: 'CONNECT',
        path: connectAuthority,
        headers: connectHeaders,
      });
      tunnel.once('error', err => done(err));
      tunnel.once('connect', (connectRes, connection, head) => {
        sock = connection;
        if (connectRes.statusCode !== 200) {
          done(new Error(`代理 CONNECT 隧道建立失败（HTTP ${connectRes.statusCode}）`));
          return;
        }
        if (head && head.length) connection.unshift(head);
        const tlsOpts = { socket: connection };
        if (!net.isIP(rawHost)) tlsOpts.servername = rawHost;
        const secure = tls.connect(tlsOpts);
        sock = secure;
        secure.once('error', err => done(err));
        const agent = new https.Agent({ keepAlive: false });
        agent.createConnection = () => secure;
        req = https.request({
          hostname: rawHost,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers,
          agent,
        }, onResponse);
        req.once('error', err => done(err));
        if (bodyBuf) req.write(bodyBuf);
        req.end();
      });
      tunnel.end();
    });

    if ([301, 302, 303, 307, 308].includes(rawRes.status) && rawRes.headers.location && redirects < 8) {
      const nextUrl = new URL(rawRes.headers.location, target);
      const nextHeaders = { ...headers };
      delete nextHeaders.Host;
      delete nextHeaders.host;
      if (nextUrl.origin !== target.origin) {
        for (const k of Object.keys(nextHeaders)) {
          if (k.toLowerCase() === 'authorization' || k.toLowerCase() === 'xi-api-key') {
            delete nextHeaders[k];
          }
        }
      }
      const nextMethod = (rawRes.status === 303 || ((rawRes.status === 301 || rawRes.status === 302) && method === 'POST')) ? 'GET' : method;
      if (nextMethod === 'GET' && method !== 'GET') {
        for (const k of Object.keys(nextHeaders)) {
          if (/^content-(length|type)$/i.test(k)) delete nextHeaders[k];
        }
      }
      const nextBody = nextMethod === 'GET' ? undefined : init.body;
      return doFetch(nextUrl.toString(), { ...init, method: nextMethod, headers: nextHeaders, body: nextBody }, redirects + 1);
    }

    const respHeaders = new Headers();
    for (const [key, value] of Object.entries(rawRes.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const v of value) respHeaders.append(key, String(v));
      } else {
        respHeaders.set(key, String(value));
      }
    }
    const noBody = [204, 205, 304].includes(rawRes.status);
    return new Response(noBody ? null : rawRes.body, {
      status: rawRes.status,
      statusText: rawRes.statusText,
      headers: respHeaders,
    });
  }

  return (urlInput, init = {}) => doFetch(urlInput, init, 0);
}

export function createSingboxProxyPool({ singboxPath = '', env = process.env, tempDir = '', resolveBinary = null } = {}) {
  const entries = new Map();
  const pending = new Map();

  function stopAccount(accountId) {
    const key = String(accountId || '').trim();
    if (!key) return;
    pending.delete(key);
    const entry = entries.get(key);
    entries.delete(key);
    if (!entry) return;
    try { entry.child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => {
      try {
        if (entry.child.exitCode == null && entry.child.signalCode == null) entry.child.kill('SIGKILL');
      } catch { /* ignore */ }
    }, 800).unref?.();
  }

  function closeAll() {
    pending.clear();
    for (const key of [...entries.keys()]) stopAccount(key);
  }

  async function ensureProxyUrl(account, { singboxPath: overrideBin = '', env: overrideEnv = env } = {}) {
    const proxy = account?.proxy;
    if (!proxy?.outbound) return null;
    if (proxy.enabled === false) {
      throw new ElevenLabsError(`ElevenLabs 账户「${account.label || account.id}」代理已暂停，已阻止直连；请先启用代理或清除代理`, {
        status: 400,
        code: 'proxy_disabled',
        accountId: account.id || '',
        accountLabel: account.label || '',
        accountFault: true,
        retryable: true,
      });
    }
    const outbound = validateHy2Outbound(proxy.outbound);
    const key = String(account.id || 'default');
    const sig = JSON.stringify(outbound);
    const starting = pending.get(key);
    if (starting?.sig === sig) return starting.task;
    if (starting) stopAccount(key);
    const existing = entries.get(key);
    if (existing && existing.sig === sig && existing.child.exitCode == null && existing.child.signalCode == null) {
      return existing.url;
    }
    if (existing) stopAccount(key);


    const task = (async () => {
      let binary = '';
      if (typeof resolveBinary === 'function') {
        try { binary = await resolveBinary(); } catch { binary = ''; }
      }
      if (!binary) binary = resolveSingboxBinary({ singboxPath: overrideBin || singboxPath, env: overrideEnv });
      if (!binary) {
        throw new ElevenLabsError('未找到 sing-box，无法启用账户 HY2 代理（已阻止直连）', {
          status: 502,
          code: 'proxy_error',
          accountId: account.id || '',
          accountLabel: account.label || '',
          accountFault: true,
          retryable: true,
        });
      }
      const listenPort = await getFreeLoopbackPort();
      if (pending.get(key)?.task !== task) throw new Error('账户代理启动已取消');
      const dir = tempDir || path.join(os.tmpdir(), 'fox-elevenlabs-proxies');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const safeId = key.replace(/[^a-zA-Z0-9._-]/g, '_');
      const cfgPath = path.join(dir, `${safeId}.${process.pid}.${listenPort}.sing-box.json`);
      const cfg = {
        log: { level: 'warn', disabled: false, timestamp: false },
        inbounds: [{ type: 'mixed', tag: 'local-in', listen: '127.0.0.1', listen_port: listenPort }],
        outbounds: [outbound],
        route: { final: 'proxy-out' },
      };
      fs.writeFileSync(cfgPath, JSON.stringify(cfg), { encoding: 'utf8', mode: 0o600 });
      const removeConfig = () => { try { fs.unlinkSync(cfgPath); } catch { /* ignore */ } };

      const child = spawn(binary, ['run', '-c', cfgPath], {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      child.unref?.();
      let stderr = '';
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1000); });
      const url = `http://127.0.0.1:${listenPort}`;
      const entry = { child, url, sig };
      entries.set(key, entry);
      child.once('exit', () => { if (entries.get(key) === entry) entries.delete(key); });
      child.once('error', () => { if (entries.get(key) === entry) entries.delete(key); });

      try {
        await waitForLoopbackPort(listenPort, 5000).finally(removeConfig);
        if (entries.get(key) !== entry || child.exitCode != null || child.signalCode != null) {
          throw new Error('sing-box 代理进程异常退出');
        }
        return url;
      } catch (err) {
        if (entries.get(key) === entry) stopAccount(key);
        const detail = sanitizeSingboxError(stderr, outbound);
        throw new ElevenLabsError(`账户 HY2 代理启动失败，已阻止直连：${err.message}${detail ? ` (${detail})` : ''}`, {
          status: 502,
          code: 'proxy_error',
          accountId: account.id || '',
          accountLabel: account.label || '',
          accountFault: true,
          retryable: true,
        });
      }
    })().finally(() => {
      if (pending.get(key)?.task === task) pending.delete(key);
    });
    pending.set(key, { sig, task });
    return task;
  }

  return { ensureProxyUrl, stopAccount, closeAll };
}

let defaultProxyPool = null;
let defaultProxyExitHookInstalled = false;

export function getDefaultProxyPool() {
  if (!defaultProxyPool) {
    defaultProxyPool = createSingboxProxyPool();
    if (!defaultProxyExitHookInstalled) {
      defaultProxyExitHookInstalled = true;
      process.once('exit', () => {
        try { defaultProxyPool?.closeAll(); } catch { /* ignore */ }
      });
    }
  }
  return defaultProxyPool;
}

export function closeDefaultProxyPool() {
  try { defaultProxyPool?.closeAll(); } catch { /* ignore */ }
}

export async function resolveAccountFetch(account, {
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  env = process.env,
  singboxPath = '',
} = {}) {
  const proxy = account?.proxy;
  if (!proxy?.outbound) return fetchImpl;
  if (proxy.enabled === false) {
    throw new ElevenLabsError(`ElevenLabs 账户「${account.label || account.id}」代理已暂停，已阻止直连；请先启用代理或清除代理`, {
      status: 400,
      code: 'proxy_disabled',
      accountId: account.id || '',
      accountLabel: account.label || '',
      accountFault: true,
      retryable: true,
    });
  }
  if (typeof proxyResolver === 'function') {
    const resolved = await proxyResolver(account);
    if (typeof resolved === 'function') return resolved;
    if (typeof resolved === 'string' && resolved.trim()) return createHttpProxyFetch(resolved.trim());
    throw new ElevenLabsError(`账户「${account.label || account.id}」代理不可用，已阻止直连`, {
      status: 502,
      code: 'proxy_error',
      accountId: account.id || '',
      accountLabel: account.label || '',
      accountFault: true,
      retryable: true,
    });
  }
  const pool = proxyPool || getDefaultProxyPool();
  const localProxyUrl = await pool.ensureProxyUrl(account, { env, singboxPath });
  if (!localProxyUrl) return fetchImpl;
  return createHttpProxyFetch(localProxyUrl);
}

export async function introspectAccount(account, {
  baseUrl = DEFAULT_BASE_URL,
  mcpUrl = DEFAULT_MCP_URL,
  oauthTokenUrl = DEFAULT_OAUTH_TOKEN_URL,
  defaultClientId = DEFAULT_MCP_CLIENT_ID,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  env = process.env,
  singboxPath = '',
  now = Date.now(),
  timeoutMs = 15000,
} = {}) {
  const apiKey = String(account?.api_key || '').trim();
  const hasOAuth = Boolean(account?.oauth && (account.oauth.access_token || account.oauth.refresh_token));
  const checkedAt = new Date(now).toISOString();
  if (!apiKey && !hasOAuth) {
    return account?.quota || null;
  }
  if (account?.proxy?.outbound && account.proxy.enabled === false) {
    return normalizeQuota({
      ...(account?.quota || {}),
      error: '代理已暂停，已阻止直连',
    });
  }

  let effectiveFetch;
  try {
    effectiveFetch = await resolveAccountFetch(account, { fetchImpl, proxyPool, proxyResolver, env, singboxPath });
  } catch (error) {
    return normalizeQuota({
      ...(account?.quota || {}),
      checked_at: account?.quota?.checked_at || null,
      error: error?.message || '账户代理启动失败，已阻止直连',
    });
  }

  const root = normalizeBaseUrl(baseUrl);
  let oauthToken = '';
  let oauthErr = '';
  if (hasOAuth) {
    try {
      const ensured = await ensureFreshOAuthToken(account, { tokenUrl: oauthTokenUrl, defaultClientId, fetchImpl: effectiveFetch, now });
      oauthToken = ensured.token;
    } catch (error) {
      oauthErr = error?.message || String(error);
    }
  }

  // Prefer xi-api-key for subscription introspection when available; otherwise use OAuth Bearer.
  const authHeader = apiKey ? { 'xi-api-key': apiKey } : (oauthToken ? { Authorization: `Bearer ${oauthToken}` } : null);
  if (!authHeader) {
    return normalizeQuota({
      ...(account?.quota || {}),
      checked_at: checkedAt,
      status: account?.quota?.status || '',
      error: oauthErr || 'MCP OAuth 授权无效，请重新授权',
    });
  }

  let resp;
  try {
    resp = await effectiveFetch(`${root}/v1/user/subscription`, {
      method: 'GET',
      headers: { ...authHeader, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return normalizeQuota({
      ...(account?.quota || {}),
      checked_at: account?.quota?.checked_at || null,
      error: `网络请求失败：${error?.message || String(error)}`,
    });
  }

  if (resp.ok) {
    let data = {};
    try { data = await resp.json(); } catch { data = {}; }
    const count = finiteNonNeg(data.character_count) ?? 0;
    const limit = finiteNonNeg(data.character_limit) ?? 0;
    const nextResetUnix = finiteNonNeg(data.next_character_count_reset_unix);
    if (!apiKey && account.oauth) {
      account.oauth = { ...account.oauth, invalid: false, error: null };
    }
    return normalizeQuota({
      checked_at: checkedAt,
      tier: String(data.tier || '').trim(),
      status: String(data.status || 'active').trim(),
      character_count: count,
      character_limit: limit,
      remaining: Math.max(0, limit - count),
      next_reset_unix: nextResetUnix && nextResetUnix > 0 ? nextResetUnix : null,
      billing_period: String(data.billing_period || '').trim(),
      can_extend: Boolean(data.can_extend_character_limit),
      allowed_to_extend: Boolean(data.allowed_to_extend_character_limit),
      auth_invalid: false,
      permission_limited: false,
      error: oauthErr || null,
    });
  }

  const parsed = await parseElevenLabsErrorBody(resp);
  const classified = classifyApiError(resp.status, parsed);

  // If this was an OAuth-only account and /v1/user/subscription rejected Bearer, verify directly against MCP endpoint!
  if (!apiKey && oauthToken) {
    try {
      await openMcpSession({ mcpUrl, accessToken: oauthToken, fetchImpl: effectiveFetch, timeoutMs });
      account.oauth = { ...account.oauth, invalid: false, error: null };
      return normalizeQuota({
        ...(account?.quota || {}),
        checked_at: checkedAt,
        status: account?.quota?.status || 'active',
        auth_invalid: false,
        permission_limited: true,
        error: 'MCP 授权有效，但 OAuth 无法直接读取额度（可补充同账号 API Key 自动自省额度，或手动填到期日）',
      });
    } catch (mcpError) {
      if (mcpError?.code === 'oauth_invalid' || mcpError?.status === 401) {
        account.oauth = { ...account.oauth, invalid: true, error: mcpError.message };
      }
      return normalizeQuota({
        ...(account?.quota || {}),
        checked_at: checkedAt,
        error: mcpError?.message || parsed.message || `MCP 自省失败（HTTP ${resp.status}）`,
      });
    }
  }

  if (classified.kind === 'missing_permissions' || (resp.status === 403 && !parsed.code.includes('invalid'))) {
    try {
      const modelsResp = await effectiveFetch(`${root}/v1/models`, {
        method: 'GET',
        headers: { 'xi-api-key': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (modelsResp.ok) {
        return normalizeQuota({
          ...(account?.quota || {}),
          checked_at: checkedAt,
          status: account?.quota?.status || 'active',
          auth_invalid: false,
          permission_limited: true,
          error: 'API Key 缺少 user_read 权限，无法自省额度（建议补齐权限或手动填到期日）',
        });
      }
      if (modelsResp.status === 401 || modelsResp.status === 403) {
        return normalizeQuota({
          ...(account?.quota || {}),
          checked_at: checkedAt,
          status: 'invalid',
          auth_invalid: true,
          permission_limited: false,
          error: parsed.message || `API Key 无效或已失效（HTTP ${modelsResp.status}）`,
        });
      }
    } catch { /* ignore */ }
  }

  if (classified.kind === 'auth_invalid' || resp.status === 401) {
    return normalizeQuota({
      ...(account?.quota || {}),
      checked_at: checkedAt,
      status: 'invalid',
      auth_invalid: true,
      permission_limited: false,
      error: parsed.message || `API Key 无效或已失效（HTTP ${resp.status}）`,
    });
  }

  return normalizeQuota({
    ...(account?.quota || {}),
    checked_at: account?.quota?.checked_at || null,
    error: parsed.message || `自省额度失败（HTTP ${resp.status}）`,
  });
}

export function sanitizeAccountView(rankedItem) {
  const { account } = rankedItem;
  const quota = account.quota;
  const oauth = account.oauth;
  return {
    id: account.id,
    label: account.label,
    apiKeyMasked: maskSecret(account.api_key),
    hasApiKey: rankedItem.hasApiKey,
    hasOAuth: rankedItem.hasOAuth,
    oauth: oauth ? {
      connected: Boolean(oauth.access_token || oauth.refresh_token) && !rankedItem.oauthInvalid,
      hasRefreshToken: Boolean(oauth.refresh_token),
      expiresAt: oauth.expires_at,
      scope: oauth.scope,
      obtainedAt: oauth.obtained_at,
      invalid: rankedItem.oauthInvalid,
      error: oauth.error,
    } : null,
    enabled: rankedItem.enabled,
    proxy: sanitizeProxyView(account.proxy),
    hasProxy: rankedItem.hasProxy,
    proxyDisabled: rankedItem.proxyDisabled,
    expiresAt: account.expires_at,
    effectiveExpiresAt: rankedItem.effectiveExpiresAt,
    effectiveExpiresSource: rankedItem.effectiveExpiresSource,
    daysUntilExpiry: rankedItem.daysUntilExpiry,
    expired: rankedItem.expired,
    authInvalid: rankedItem.authInvalid,
    expiredReason: rankedItem.expiredReason,
    missingCredential: rankedItem.missingCredential,
    usable: rankedItem.usable,
    usesOverage: rankedItem.usesOverage,
    state: rankedItem.state,
    statusText: rankedItem.statusText,
    priorityRank: rankedItem.priorityRank,
    quota: quota ? {
      checkedAt: quota.checked_at,
      tier: quota.tier,
      status: quota.status,
      characterCount: quota.character_count,
      characterLimit: quota.character_limit,
      remaining: quota.remaining,
      nextResetUnix: quota.next_reset_unix,
      nextResetAt: quota.next_reset_at,
      billingPeriod: quota.billing_period,
      canExtend: quota.can_extend,
      allowedToExtend: quota.allowed_to_extend,
      permissionLimited: quota.permission_limited,
      error: quota.error,
    } : null,
  };
}

export function buildConfigSummary(store, { mode, now = Date.now(), requiredChars = 1 } = {}) {
  const effectiveMode = normalizeMode(mode || store.mode || DEFAULT_MODE);
  const ranked = rankAccounts(store.accounts, { mode: effectiveMode, now, requiredChars });
  let totalRemaining = 0;
  let totalLimit = 0;
  let knownQuotaCount = 0;
  let usableCount = 0;
  let expiredCount = 0;
  let exhaustedCount = 0;

  for (const item of ranked) {
    if (item.usable) usableCount++;
    if (item.expired) expiredCount++;
    else if (item.exhausted) exhaustedCount++;
    if (item.enabled && !item.proxyDisabled && !item.expired && !item.missingCredential && item.remaining !== null) {
      totalRemaining += item.remaining;
      knownQuotaCount++;
    }
    if (item.enabled && !item.proxyDisabled && !item.expired && !item.missingCredential && item.limit !== null) {
      totalLimit += item.limit;
    }
  }

  return {
    configPath: store.configPath,
    mode: effectiveMode,
    baseUrl: store.baseUrl,
    mcpUrl: store.mcpUrl || DEFAULT_MCP_URL,
    mcpClientId: store.mcpClientId || '',
    source: store.source,
    configured: store.accounts.length > 0,
    totalCount: store.accounts.length,
    usableCount,
    expiredCount,
    exhaustedCount,
    totalRemaining: knownQuotaCount > 0 ? totalRemaining : null,
    totalLimit: knownQuotaCount > 0 ? totalLimit : null,
    accounts: ranked.map(sanitizeAccountView),
  };
}

export async function refreshAccounts({
  id = null,
  onlyStale = false,
  staleMs = DEFAULT_STALE_MS,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
} = {}) {
  const store = resolveAccountStore({ env, configPath });
  const targets = store.accounts.filter(acc => {
    if (id && acc.id !== id) return false;
    const hasCred = Boolean(String(acc.api_key || '').trim() || (acc.oauth && (acc.oauth.access_token || acc.oauth.refresh_token)));
    if (!hasCred) return false;
    if (acc.proxy?.outbound && acc.proxy.enabled === false) return false;
    if (onlyStale) return needsQuotaRefresh(acc, { now, staleMs });
    return acc.enabled !== false || Boolean(id);
  });

  if (targets.length > 0) {
    const results = await Promise.all(targets.map(async acc => ({
      acc,
      quota: await introspectAccount(acc, {
        baseUrl: store.baseUrl,
        mcpUrl: store.mcpUrl,
        oauthTokenUrl: store.oauthTokenUrl,
        defaultClientId: store.mcpClientId || DEFAULT_MCP_CLIENT_ID,
        fetchImpl,
        proxyPool,
        proxyResolver,
        env,
        singboxPath,
        now,
      }),
    })));
    for (const { acc, quota } of results) {
      acc.quota = quota;
    }
    if (store.source === 'file') {
      writeRawConfig(store.configPath, {
        mode: store.mode,
        base_url: store.baseUrl,
        mcp_url: store.mcpUrl,
        mcp_client_id: store.mcpClientId,
        accounts: store.accounts,
      });
    }
  }

  return store;
}

export function estimateCharacterCost(text, modelId = DEFAULT_MODEL_ID, mode = DEFAULT_MODE) {
  const len = Array.from(String(text || '')).length;
  if (len <= 0) return 1;
  const m = String(modelId || '').toLowerCase();
  if (normalizeMode(mode) === 'mcp') return len;
  const factor = (m.includes('flash') || m.includes('turbo')) ? 0.5 : 1;
  return Math.max(1, Math.ceil(len * factor));
}

function persistStore(store) {
  if (store.source !== 'file') return;
  writeRawConfig(store.configPath, {
    mode: store.mode,
    base_url: store.baseUrl,
    mcp_url: store.mcpUrl,
    mcp_client_id: store.mcpClientId,
    accounts: store.accounts,
  });
}

async function readMcpBalance(account, baseUrl, accountFetch, now) {
  try {
    const response = await accountFetch(`${normalizeBaseUrl(baseUrl)}/v1/user/subscription`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${account.oauth.access_token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const data = await response.json();
      const count = finiteNonNeg(data?.character_count);
      const limit = finiteNonNeg(data?.character_limit);
      if (count !== null && limit !== null) {
        return normalizeQuota({
          ...account.quota, checked_at: new Date(now).toISOString(),
          character_count: count, character_limit: limit, remaining: Math.max(0, limit - count),
          error: null,
        });
      }
    }
  } catch { /* Retry on the next quota refresh, never replay the generation. */ }
  return normalizeQuota({ ...account.quota, checked_at: null, character_count: null, remaining: null });
}

export async function callWithFailover({
  mode = null,
  requiredChars = 1,
  accountId = null,
  refreshStale = true,
  staleMs = DEFAULT_STALE_MS,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
  execute,
}) {
  let store = resolveAccountStore({ env, configPath });
  const effectiveMode = normalizeMode(mode || store.mode || DEFAULT_MODE);
  if (store.accounts.length === 0) {
    throw new ElevenLabsError('尚未配置 ElevenLabs 账户，请先在设置 → 第三方服务 → ElevenLabs 中添加账户', {
      status: 400,
      code: 'not_configured',
    });
  }

  if (refreshStale) {
    store = await refreshAccounts({
      id: accountId || null,
      onlyStale: true,
      staleMs,
      env,
      configPath: store.configPath,
      fetchImpl,
      proxyPool,
      proxyResolver,
      singboxPath,
      now,
    });
  }

  const ranked = rankAccounts(store.accounts, { mode: effectiveMode, now, requiredChars });
  let candidates;
  if (accountId) {
    const picked = ranked.find(item => item.account.id === accountId);
    if (!picked) {
      throw new ElevenLabsError(`未找到指定的 ElevenLabs 账户（${accountId}）`, { status: 404, code: 'account_not_found' });
    }
    if (!picked.enabled) {
      throw new ElevenLabsError(`ElevenLabs 账户「${picked.account.label}」已停用`, { status: 400, code: 'account_disabled' });
    }
    if (picked.proxyDisabled) {
      throw new ElevenLabsError(`ElevenLabs 账户「${picked.account.label}」代理已暂停，已阻止直连；请先启用代理或清除代理`, { status: 400, code: 'proxy_disabled' });
    }
    if (picked.missingCredential) {
      throw new ElevenLabsError(
        effectiveMode === 'mcp'
          ? `ElevenLabs 账户「${picked.account.label}」尚未完成 MCP OAuth 授权`
          : `ElevenLabs 账户「${picked.account.label}」尚未配置 API Key`,
        { status: 400, code: effectiveMode === 'mcp' ? 'missing_oauth' : 'missing_api_key' },
      );
    }
    if (picked.expired) {
      throw new ElevenLabsError(`ElevenLabs 账户「${picked.account.label}」已过期或失效：${picked.expiredReason}`, { status: 400, code: 'account_expired' });
    }
    candidates = [picked];
  } else {
    candidates = ranked.filter(item => item.usable);
  }

  if (candidates.length === 0) {
    const reasons = ranked.map(item => `${item.account.label}(${item.statusText}${item.expiredReason ? `: ${item.expiredReason}` : ''})`).join('；');
    throw new ElevenLabsError(
      `当前为 ${effectiveMode.toUpperCase()} 模式，没有可用的 ElevenLabs 账户（共 ${ranked.length} 个：${reasons}）`,
      { status: 400, code: 'no_usable_accounts' },
    );
  }

  const attempted = [];
  let dirty = false;

  for (const candidate of candidates) {
    const acc = candidate.account;
    try {
      const accountFetch = await resolveAccountFetch(acc, { fetchImpl, proxyPool, proxyResolver, env, singboxPath });
      const response = await execute({
        account: acc,
        baseUrl: store.baseUrl,
        mcpUrl: store.mcpUrl,
        oauthTokenUrl: store.oauthTokenUrl,
        defaultClientId: store.mcpClientId || DEFAULT_MCP_CLIENT_ID,
        mode: effectiveMode,
        ranked: candidate,
        fetchImpl: accountFetch,
        markDirty: () => { dirty = true; },
      });

      if (effectiveMode === 'mcp' && (response?.deductChars || response?.syncQuota)) {
        // A flow can settle after submission. Read the absolute balance so repeated
        // polls never debit it twice. A failed read must never retry a paid call.
        acc.quota = await readMcpBalance(acc, store.baseUrl, accountFetch, now);
        dirty = true;
      } else if (effectiveMode === 'api') {
        const cost = Number.isFinite(Number(response?.characterCost))
          ? Math.max(0, Number(response.characterCost))
          : (response?.deductChars ? requiredChars : 0);
        if (Number.isFinite(cost) && cost > 0 && Number.isFinite(acc.quota?.character_limit)) {
          const nextCount = (acc.quota.character_count || 0) + cost;
          acc.quota = {
            ...acc.quota,
            character_count: nextCount,
            remaining: Math.max(0, acc.quota.character_limit - nextCount),
          };
          dirty = true;
        }
      }

      if (dirty) persistStore(store);

      attempted.push({ id: acc.id, label: acc.label, mode: effectiveMode, ok: true });
      return {
        result: response,
        account: acc,
        ranked: candidate,
        mode: effectiveMode,
        attempted,
      };
    } catch (error) {
      const isApiErr = error instanceof ElevenLabsError;
      if (!isApiErr || !error.accountFault) {
        if (dirty) persistStore(store);
        throw error;
      }

      attempted.push({
        id: acc.id,
        label: acc.label,
        mode: effectiveMode,
        ok: false,
        code: error.code,
        message: error.message,
      });

      if (error.code === 'oauth_invalid' && acc.oauth) {
        acc.oauth = { ...acc.oauth, invalid: true, error: error.message };
        dirty = true;
      } else if (error.code === 'auth_invalid') {
        acc.quota = normalizeQuota({
          ...(acc.quota || {}),
          checked_at: new Date(now).toISOString(),
          status: 'invalid',
          auth_invalid: true,
          error: error.message,
        });
        dirty = true;
      } else if (error.code === 'quota_exceeded') {
        const prevLimit = acc.quota?.character_limit;
        const clampedRemaining = Math.max(0, Math.min(acc.quota?.remaining ?? 0, Math.max(0, requiredChars - 1)));
        acc.quota = normalizeQuota({
          ...(acc.quota || {}),
          checked_at: new Date(now).toISOString(),
          character_count: Number.isFinite(prevLimit) ? Math.max(0, prevLimit - clampedRemaining) : (acc.quota?.character_count ?? null),
          character_limit: prevLimit ?? null,
          remaining: clampedRemaining,
          error: error.message,
        });
        dirty = true;
      }
    }
  }

  if (dirty) persistStore(store);

  const summary = attempted.map(a => `${a.label}: ${a.message || a.code}`).join('；');
  throw new ElevenLabsError(`所有可用 ElevenLabs 账户均调用失败（${summary}）`, {
    status: 502,
    code: 'all_accounts_failed',
    detail: attempted,
  });
}

export async function callMcpWithFailover({
  requiredChars = 0,
  deductChars = false,
  accountId = null,
  refreshStale = true,
  timeoutMs = 60000,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
  run,
}) {
  return callWithFailover({
    mode: 'mcp',
    requiredChars,
    accountId,
    refreshStale,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
    execute: async ({ account, mcpUrl, oauthTokenUrl, defaultClientId, fetchImpl: accountFetch, markDirty }) => {
      const attemptWithToken = async (forceRefresh) => {
        const ensured = await ensureFreshOAuthToken(account, {
          tokenUrl: oauthTokenUrl,
          defaultClientId,
          fetchImpl: accountFetch,
          now,
          forceRefresh,
        });
        if (ensured.refreshed) markDirty();
        const session = await openMcpSession({ mcpUrl, accessToken: ensured.token, fetchImpl: accountFetch, timeoutMs: Math.min(timeoutMs, 20000) });
        return run({
          account,
          mcpUrl,
          accessToken: ensured.token,
          sessionId: session.sessionId,
          serverInfo: session.serverInfo,
          fetchImpl: accountFetch,
          call: (method, params, id = 2) => mcpSessionRequest({
            mcpUrl,
            accessToken: ensured.token,
            sessionId: session.sessionId,
            method,
            params,
            id,
            fetchImpl: accountFetch,
            timeoutMs,
          }),
        });
      };

      try {
        const out = await attemptWithToken(false);
        return { ...out, deductChars };
      } catch (error) {
        // Retry once with refreshed OAuth token if access token was rejected and we have a refresh_token.
        if (error instanceof ElevenLabsError && error.code === 'oauth_invalid' && account.oauth?.refresh_token) {
          const out = await attemptWithToken(true);
          return { ...out, deductChars };
        }
        throw error;
      }
    },
  });
}

function extractMcpToolErrorText(result) {
  if (!result || typeof result !== 'object') return '';
  if (Array.isArray(result.content)) {
    return result.content
      .map(block => (typeof block?.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
}

async function listAllMcpTools(call, { startId = 2, maxPages = 20 } = {}) {
  const tools = [];
  const seenCursors = new Set();
  let cursor = undefined;
  let nextId = startId;
  for (let page = 0; page < maxPages; page++) {
    const listed = await call('tools/list', cursor ? { cursor } : {}, nextId++);
    const batch = Array.isArray(listed.result?.tools) ? listed.result.tools : [];
    tools.push(...batch);
    const nextCursor = typeof listed.result?.nextCursor === 'string' && listed.result.nextCursor.trim()
      ? listed.result.nextCursor.trim()
      : '';
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return { tools, nextId };
}

function parseMcpStructuredPayload(toolResult) {
  if (toolResult?.structuredContent && typeof toolResult.structuredContent === 'object') {
    return toolResult.structuredContent;
  }
  const content = Array.isArray(toolResult?.content) ? toolResult.content : [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      try {
        const parsed = JSON.parse(block.text);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch { /* ignore non-JSON text */ }
    }
  }
  return null;
}

function collectCreativeFlowAudioUrls(statusData) {
  const urls = [];
  const push = (u) => {
    const s = String(u || '').trim();
    if (s && /^https?:\/\//i.test(s) && !urls.includes(s)) urls.push(s);
  };
  if (Array.isArray(statusData?.generation_links)) {
    for (const item of statusData.generation_links) {
      push(item?.download_url);
      push(item?.fallback_download_url);
      push(item?.url);
    }
  }
  if (Array.isArray(statusData?.generations)) {
    for (const gen of statusData.generations) {
      push(gen?.content_url);
      push(gen?.full_res_url);
      push(gen?.download_url);
      push(gen?.url);
    }
  }
  if (Array.isArray(statusData?.media)) {
    for (const m of statusData.media) {
      push(m?.master_url);
      push(m?.url);
      push(m?.download_url);
    }
  }
  return urls;
}

function extractCreativeFlowCredits(statusData, startPayload = null) {
  if (Array.isArray(statusData?.generations)) {
    let total = 0;
    let found = false;
    for (const gen of statusData.generations) {
      const credits = finiteNonNeg(gen?.price?.credits);
      if (Number.isFinite(credits) && credits >= 0) {
        total += credits;
        found = true;
      }
    }
    if (found) return Math.ceil(total);
  }
  if (Array.isArray(startPayload?.results)) {
    let total = 0;
    let found = false;
    for (const item of startPayload.results) {
      if (item?.credit_costs && typeof item.credit_costs === 'object') {
        for (const val of Object.values(item.credit_costs)) {
          const credits = finiteNonNeg(val);
          if (Number.isFinite(credits) && credits >= 0) {
            total += credits;
            found = true;
          }
        }
      }
    }
    if (found) return Math.ceil(total);
  }
  return null;
}

async function resolveCreativeFlowAudio({
  call,
  startPayload,
  accessToken,
  fetchImpl = fetch,
  timeoutMs = 90000,
  startId = 10,
  sleepImpl = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const flowId = String(startPayload?.flow_id || '').trim();
  const sessionIds = Array.isArray(startPayload?.session_ids)
    ? startPayload.session_ids.filter(Boolean).map(String)
    : (startPayload?.session_id ? [String(startPayload.session_id)] : []);
  if (!flowId || sessionIds.length === 0) return null;

  const deadline = Date.now() + Math.max(timeoutMs || 60000, 90000);
  let nextId = startId;
  let waitMs = Math.min(5000, Math.max(1000, Math.round((Number(startPayload?.poll_after_seconds) || 2) * 1000)));
  let lastStatus = null;

  while (Date.now() < deadline) {
    await sleepImpl(waitMs);
    const polled = await call('tools/call', {
      name: 'creative_get_flow_run_status',
      arguments: { flow_id: flowId, session_ids: sessionIds },
    }, nextId++);
    const pollResult = polled.result;
    if (pollResult?.isError) {
      const errText = extractMcpToolErrorText(pollResult) || 'ElevenLabs MCP 查询生成状态失败';
      const classified = classifyApiError(0, { code: '', message: errText });
      throw new ElevenLabsError(errText, {
        status: classified.kind === 'quota_exceeded' ? 402 : 400,
        code: classified.kind,
        retryable: classified.retryable,
        accountFault: classified.accountFault,
        detail: pollResult,
      });
    }
    const statusData = parseMcpStructuredPayload(pollResult);
    lastStatus = statusData;
    const urls = collectCreativeFlowAudioUrls(statusData);
    if (urls.length > 0 && (statusData?.all_completed || statusData?.generations?.some(g => g?.status === 'completed'))) {
      for (const mediaUrl of urls) {
        const dl = await downloadMcpMedia(mediaUrl, { accessToken, fetchImpl, timeoutMs: 30000 });
        if (dl) {
          return {
            buffer: dl.buffer,
            contentType: dl.contentType,
            credits: extractCreativeFlowCredits(statusData, startPayload),
            statusData,
          };
        }
      }
      throw new ElevenLabsError('ElevenLabs MCP 音频已生成但下载失败', {
        status: 502,
        code: 'mcp_download_failed',
        detail: statusData,
      });
    }
    if (statusData?.has_failures) {
      const failedGen = Array.isArray(statusData.generations)
        ? statusData.generations.find(g => g?.status === 'failed' || g?.error)
        : null;
      const errMsg = String(failedGen?.error || statusData?.error || 'ElevenLabs MCP 音频生成失败');
      const classified = classifyApiError(0, { code: '', message: errMsg });
      throw new ElevenLabsError(errMsg, {
        status: classified.kind === 'quota_exceeded' ? 402 : 502,
        code: classified.kind,
        retryable: classified.retryable,
        accountFault: classified.accountFault,
        detail: statusData,
      });
    }
    if (statusData?.all_completed) break;
    const nextPoll = Number(statusData?.poll_after_seconds);
    if (Number.isFinite(nextPoll) && nextPoll > 0) {
      waitMs = Math.min(5000, Math.max(1000, Math.round(nextPoll * 1000)));
    }
  }

  throw new ElevenLabsError('ElevenLabs MCP 等待音频生成超时', {
    status: 504,
    code: 'mcp_generation_timeout',
    detail: lastStatus,
  });
}

const FEATURED_CREATIVE_TOOLS = [
  'creative_generate_speech',
  'creative_list_voices',
  'creative_get_flow_run_status',
  'creative_get_generations',
  'creative_generate_in_flow',
  'creative_transcribe_audio',
  'creative_design_voice',
  'creative_save_designed_voice',
  'creative_generate_image',
  'creative_generate_video',
  'account_get_usage',
  'text_to_speech',
  'text_to_sound_effects',
];

function mcpToolPriority(tool) {
  const name = String(tool?.name || '').toLowerCase();
  const featuredIdx = FEATURED_CREATIVE_TOOLS.indexOf(name);
  if (featuredIdx >= 0) return featuredIdx;
  if (name.startsWith('creative_')) return 100;
  if (name.startsWith('agents_')) return 300;
  return 200;
}

export function prioritizeMcpTools(tools, { includeAgents = false } = {}) {
  const list = Array.isArray(tools) ? tools : [];
  const filtered = includeAgents
    ? list.slice()
    : list.filter(tool => !String(tool?.name || '').toLowerCase().startsWith('agents_'));
  return filtered
    .map((tool, index) => ({ tool, index, rank: mcpToolPriority(tool) }))
    .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
    .map(item => item.tool);
}

export async function listMcpTools({
  accountId = null,
  includeAgents = undefined,
  refreshStale = true,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
} = {}) {
  const withAgents = includeAgents !== undefined ? Boolean(includeAgents) : String(env.ELEVENLABS_INCLUDE_AGENTS || '') === '1';
  const { result, account, attempted } = await callMcpWithFailover({
    requiredChars: 0,
    accountId,
    refreshStale,
    timeoutMs: 30000,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
    run: async ({ call, serverInfo }) => {
      const { tools } = await listAllMcpTools(call, { startId: 2 });
      return { tools: prioritizeMcpTools(tools, { includeAgents: withAgents }), serverInfo };
    },
  });
  return {
    tools: result.tools,
    serverInfo: result.serverInfo,
    account: { id: account.id, label: account.label },
    attempted,
  };
}

export async function callMcpTool({
  name,
  arguments: toolArgs = {},
  requiredChars = 0,
  deductChars = false,
  accountId = null,
  refreshStale = true,
  timeoutMs = 90000,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
}) {
  const toolName = String(name || '').trim();
  if (!toolName) {
    throw new ElevenLabsError('缺少 MCP 工具名称（name）', { status: 400, code: 'missing_tool_name' });
  }
  const { result, account, attempted } = await callMcpWithFailover({
    requiredChars,
    deductChars,
    accountId,
    refreshStale,
    timeoutMs,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
    run: async ({ call }) => {
      const called = await call('tools/call', { name: toolName, arguments: toolArgs || {} }, 2);
      const toolResult = called.result;
      if (toolResult?.isError) {
        const errText = extractMcpToolErrorText(toolResult) || `MCP 工具 ${toolName} 执行失败`;
        const classified = classifyApiError(0, { code: '', message: errText });
        throw new ElevenLabsError(errText, {
          status: classified.kind === 'quota_exceeded' ? 402 : 400,
          code: classified.kind,
          retryable: classified.retryable,
          accountFault: classified.accountFault,
          detail: toolResult,
        });
      }
      const payload = parseMcpStructuredPayload(toolResult);
      const completed = toolName === 'creative_get_flow_run_status' &&
        Boolean(payload?.all_completed || payload?.generation_links?.length || payload?.has_failures);
      const syncQuota = completed || Boolean(payload?.flow_id && toolName !== 'creative_get_flow_run_status' &&
        (payload.session_ids?.length || payload.session_id)) ||
        /^(creative_generate_|generate_|text_to_)/.test(toolName);
      return { toolResult, syncQuota };
    },
  });
  return {
    toolName,
    result: result.toolResult,
    account: {
      id: account.id,
      label: account.label,
      remaining: account.quota?.remaining ?? null,
    },
    attempted,
  };
}

function pickToolByNames(tools, preferredPatterns) {
  for (const pattern of preferredPatterns) {
    const found = tools.find(tool => pattern.test(String(tool?.name || '').toLowerCase()));
    if (found) return found;
  }
  return null;
}

function mapArgsToSchema(schema, candidates) {
  const props = schema?.properties && typeof schema.properties === 'object' ? schema.properties : null;
  if (!props) {
    const fallback = {};
    for (const [keys, value] of candidates) {
      if (value !== undefined && value !== null && value !== '') fallback[keys[0]] = value;
    }
    return fallback;
  }
  const out = {};
  for (const [keys, value] of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const match = keys.find(key => Object.hasOwn(props, key));
    if (match) out[match] = value;
  }
  return out;
}

async function extractAudioFromMcpResult(toolResult, { accessToken, fetchImpl = fetch, timeoutMs = 30000 }) {
  const content = Array.isArray(toolResult?.content) ? toolResult.content : [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'audio' && typeof block.data === 'string' && block.data) {
      return {
        buffer: Buffer.from(block.data, 'base64'),
        contentType: block.mimeType || 'audio/mpeg',
      };
    }
    if (block.type === 'resource' && typeof block.resource?.blob === 'string' && block.resource.blob) {
      return {
        buffer: Buffer.from(block.resource.blob, 'base64'),
        contentType: block.resource.mimeType || 'audio/mpeg',
      };
    }
    if (block.type === 'resource' && typeof block.resource?.uri === 'string' && /^https?:\/\//i.test(block.resource.uri)) {
      const dl = await downloadMcpMedia(block.resource.uri, { accessToken, fetchImpl, timeoutMs });
      if (dl) return dl;
    }
  }

  // Look for JSON payload or URL inside text blocks.
  for (const block of content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    const text = block.text.trim();
    const dataUri = text.match(/data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/i);
    if (dataUri) {
      return { buffer: Buffer.from(dataUri[2], 'base64'), contentType: dataUri[1] };
    }
    try {
      const parsed = JSON.parse(text);
      const b64 = parsed?.audio_base64 || parsed?.audio || parsed?.data;
      if (typeof b64 === 'string' && b64.length > 32 && /^[A-Za-z0-9+/=\s]+$/.test(b64)) {
        return { buffer: Buffer.from(b64, 'base64'), contentType: parsed?.mime_type || 'audio/mpeg' };
      }
      const mediaUrl = parsed?.audio_url || parsed?.download_url || parsed?.url || parsed?.file_url;
      if (typeof mediaUrl === 'string' && /^https?:\/\//i.test(mediaUrl)) {
        const dl = await downloadMcpMedia(mediaUrl, { accessToken, fetchImpl, timeoutMs });
        if (dl) return dl;
      }
    } catch { /* not JSON */ }
    const urlMatch = text.match(/https?:\/\/[^\s"'<>]+(?:\.mp3|\.wav|\.ogg|\.m4a|\/audio|download|storage\.googleapis\.com|elevenlabs\.io)[^\s"'<>]*/i);
    if (urlMatch) {
      const dl = await downloadMcpMedia(urlMatch[0], { accessToken, fetchImpl, timeoutMs });
      if (dl) return dl;
    }
  }
  return null;
}

async function downloadMcpMedia(mediaUrl, { accessToken, fetchImpl = fetch, timeoutMs = 30000 }) {
  const headers = {};
  try {
    const parsed = new URL(mediaUrl);
    if (parsed.hostname.endsWith('elevenlabs.io') && accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  } catch { return null; }
  const resp = await fetchImpl(mediaUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) return null;
  const ct = String(resp.headers?.get?.('content-type') || 'audio/mpeg');
  if (ct.includes('text/html')) return null;
  const buffer = Buffer.from(await resp.arrayBuffer());
  if (!buffer.length) return null;
  return { buffer, contentType: ct };
}

export async function performElevenLabsRequest({
  method = 'GET',
  apiPath,
  query = null,
  body = undefined,
  headers = {},
  responseType = 'json',
  requiredChars = 0,
  deductChars = false,
  accountId = null,
  refreshStale = true,
  timeoutMs = 60000,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
}) {
  const normalizedPath = String(apiPath || '').startsWith('/') ? String(apiPath) : `/${String(apiPath || '')}`;

  return callWithFailover({
    mode: 'api',
    requiredChars: Math.max(0, requiredChars),
    accountId,
    refreshStale,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
    execute: async ({ account, baseUrl, fetchImpl: accountFetch }) => {
      const url = new URL(`${baseUrl}${normalizedPath}`);
      if (query && typeof query === 'object') {
        for (const [k, v] of Object.entries(query)) {
          if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
        }
      }

      const reqHeaders = {
        'xi-api-key': account.api_key,
        ...headers,
      };
      let reqBody = body;
      if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer) && typeof body !== 'string') {
        reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
        reqBody = JSON.stringify(body);
      }

      const resp = await accountFetch(url.toString(), {
        method,
        headers: reqHeaders,
        body: reqBody,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!resp.ok) {
        const parsed = await parseElevenLabsErrorBody(resp);
        const classified = classifyApiError(resp.status, parsed);
        throw new ElevenLabsError(
          `ElevenLabs 请求失败（HTTP ${resp.status}${parsed.message ? `: ${parsed.message}` : ''}）`,
          {
            status: resp.status,
            code: classified.kind,
            accountId: account.id,
            accountLabel: account.label,
            retryable: classified.retryable,
            accountFault: classified.accountFault,
            detail: parsed.detail,
          },
        );
      }

      const headerCostRaw = resp.headers?.get?.('character-cost');
      const headerCost = headerCostRaw !== null && headerCostRaw !== undefined && headerCostRaw !== '' && Number.isFinite(Number(headerCostRaw))
        ? Number(headerCostRaw)
        : undefined;
      const contentType = resp.headers?.get?.('content-type') || (responseType === 'buffer' ? 'audio/mpeg' : 'application/json');

      if (responseType === 'buffer') {
        const buffer = Buffer.from(await resp.arrayBuffer());
        return {
          buffer,
          contentType,
          characterCost: headerCost,
          deductChars,
          requestId: resp.headers?.get?.('request-id') || '',
        };
      }
      const data = await resp.json();
      return {
        data,
        contentType,
        characterCost: headerCost,
        deductChars,
        requestId: resp.headers?.get?.('request-id') || '',
      };
    },
  });
}

export async function synthesizeSpeech({
  text,
  voiceId = DEFAULT_VOICE_ID,
  modelId = DEFAULT_MODEL_ID,
  outputFormat = DEFAULT_OUTPUT_FORMAT,
  voiceSettings = undefined,
  languageCode = undefined,
  seed = undefined,
  previousText = undefined,
  nextText = undefined,
  mode = null,
  accountId = null,
  refreshStale = true,
  timeoutMs = 60000,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new ElevenLabsError('请提供要合成的文本（text）', { status: 400, code: 'missing_text' });
  }
  const cleanVoice = String(voiceId || DEFAULT_VOICE_ID).trim() || DEFAULT_VOICE_ID;
  const cleanModel = String(modelId || DEFAULT_MODEL_ID).trim() || DEFAULT_MODEL_ID;
  const cleanFormat = String(outputFormat || DEFAULT_OUTPUT_FORMAT).trim() || DEFAULT_OUTPUT_FORMAT;

  const store = resolveAccountStore({ env, configPath });
  const effectiveMode = normalizeMode(mode || store.mode || DEFAULT_MODE);
  const requiredChars = estimateCharacterCost(cleanText, cleanModel, effectiveMode);

  if (effectiveMode === 'mcp') {
    const { result, account, attempted } = await callMcpWithFailover({
      requiredChars,
      deductChars: true,
      accountId,
      refreshStale,
      timeoutMs: Math.max(timeoutMs || 60000, 90000),
      env,
      configPath,
      fetchImpl,
      proxyPool,
      proxyResolver,
      singboxPath,
      now,
      run: async ({ call, accessToken, fetchImpl: accountFetch }) => {
        const { tools, nextId } = await listAllMcpTools(call, { startId: 2 });
        const ttsTool = pickToolByNames(tools, [
          /^creative_generate_speech$/,
          /^text_to_speech$/,
          /^generate_speech$/,
          /generate.*speech/,
          /text.*speech/,
          /speech/,
        ]);
        if (!ttsTool) {
          throw new ElevenLabsError('ElevenLabs MCP 未暴露语音合成（TTS）工具', { status: 502, code: 'mcp_tool_missing' });
        }
        let toolArgs;
        if (ttsTool.name === 'creative_generate_speech') {
          const allowedModels = ttsTool.inputSchema?.properties?.model_id?.enum;
          const effectiveModel = Array.isArray(allowedModels) && allowedModels.length > 0 && !allowedModels.includes(cleanModel)
            ? (allowedModels.includes(DEFAULT_MODEL_ID) ? DEFAULT_MODEL_ID : allowedModels[0])
            : cleanModel;
          toolArgs = {
            prompt: cleanText,
            voice_id: cleanVoice,
            model_id: effectiveModel,
            generations_count: 1,
          };
          const modelParams = {};
          if (languageCode) modelParams.language_code = String(languageCode).trim();
          if (voiceSettings && typeof voiceSettings === 'object' && Object.keys(voiceSettings).length > 0) {
            modelParams.voice_settings = voiceSettings;
          }
          if (Object.keys(modelParams).length > 0) {
            toolArgs.model_parameters = modelParams;
          }
        } else {
          toolArgs = mapArgsToSchema(ttsTool.inputSchema, [
            [['text', 'prompt'], cleanText],
            [['voice_id', 'voiceId', 'voice'], cleanVoice],
            [['model_id', 'modelId', 'model'], cleanModel],
            [['output_format', 'outputFormat', 'format'], cleanFormat],
            [['language_code', 'languageCode', 'language'], languageCode],
            [['stability'], voiceSettings?.stability],
            [['similarity_boost'], voiceSettings?.similarity_boost],
            [['style'], voiceSettings?.style],
            [['speed'], voiceSettings?.speed],
            [['voice_settings'], voiceSettings],
          ]);
        }
        const called = await call('tools/call', { name: ttsTool.name, arguments: toolArgs }, nextId);
        const toolResult = called.result;
        if (toolResult?.isError) {
          const errText = extractMcpToolErrorText(toolResult) || 'ElevenLabs MCP 合成失败';
          const classified = classifyApiError(0, { code: '', message: errText });
          throw new ElevenLabsError(errText, {
            status: classified.kind === 'quota_exceeded' ? 402 : 400,
            code: classified.kind,
            retryable: classified.retryable,
            accountFault: classified.accountFault,
            detail: toolResult,
          });
        }
        const structured = parseMcpStructuredPayload(toolResult);
        if (structured?.flow_id && (Array.isArray(structured.session_ids) || structured.session_id)) {
          const flowMedia = await resolveCreativeFlowAudio({
            call,
            startPayload: structured,
            accessToken,
            fetchImpl: accountFetch,
            timeoutMs,
            startId: nextId + 1,
          });
          if (flowMedia) {
            return {
              buffer: flowMedia.buffer,
              contentType: flowMedia.contentType,
              characterCost: flowMedia.credits,
              toolName: ttsTool.name,
              mcpResult: flowMedia.statusData || toolResult,
            };
          }
        }
        const media = await extractAudioFromMcpResult(toolResult, { accessToken, fetchImpl: accountFetch, timeoutMs: 30000 });
        if (!media) {
          throw new ElevenLabsError(
            `ElevenLabs MCP 工具「${ttsTool.name}」未返回可下载音频数据：${extractMcpToolErrorText(toolResult).slice(0, 160)}`,
            { status: 502, code: 'mcp_no_audio', detail: toolResult },
          );
        }
        return {
          buffer: media.buffer,
          contentType: media.contentType,
          characterCost: null,
          toolName: ttsTool.name,
          mcpResult: toolResult,
        };
      },
    });
    return {
      buffer: result.buffer,
      contentType: result.contentType || 'audio/mpeg',
      characterCost: result.characterCost,
      mode: 'mcp',
      toolName: result.toolName,
      account: {
        id: account.id,
        label: account.label,
        remaining: account.quota?.remaining ?? null,
      },
      attempted,
    };
  }

  const payload = {
    text: cleanText,
    model_id: cleanModel,
  };
  if (voiceSettings && typeof voiceSettings === 'object' && Object.keys(voiceSettings).length > 0) {
    payload.voice_settings = voiceSettings;
  }
  if (languageCode) payload.language_code = String(languageCode).trim();
  if (seed !== undefined && seed !== null && Number.isFinite(Number(seed))) payload.seed = Math.trunc(Number(seed));
  if (previousText) payload.previous_text = String(previousText);
  if (nextText) payload.next_text = String(nextText);

  const { result, account, attempted } = await performElevenLabsRequest({
    method: 'POST',
    apiPath: `/v1/text-to-speech/${encodeURIComponent(cleanVoice)}`,
    query: { output_format: cleanFormat },
    headers: { Accept: 'audio/mpeg' },
    body: payload,
    responseType: 'buffer',
    requiredChars,
    deductChars: true,
    accountId,
    refreshStale,
    timeoutMs,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
  });

  return {
    buffer: result.buffer,
    contentType: result.contentType || 'audio/mpeg',
    characterCost: result.characterCost ?? requiredChars,
    requestId: result.requestId || '',
    mode: 'api',
    account: {
      id: account.id,
      label: account.label,
      remaining: account.quota?.remaining ?? null,
    },
    attempted,
  };
}

export async function generateSoundEffect({
  text,
  durationSeconds = undefined,
  promptInfluence = undefined,
  mode = null,
  accountId = null,
  refreshStale = true,
  timeoutMs = 60000,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new ElevenLabsError('请提供音效描述文本（text）', { status: 400, code: 'missing_text' });
  }
  const store = resolveAccountStore({ env, configPath });
  const effectiveMode = normalizeMode(mode || store.mode || DEFAULT_MODE);
  const requiredChars = Math.max(100, Math.round((Number(durationSeconds) || 5) * 40));

  if (effectiveMode === 'mcp') {
    const { result, account, attempted } = await callMcpWithFailover({
      requiredChars,
      deductChars: true,
      accountId,
      refreshStale,
      timeoutMs: Math.max(timeoutMs || 60000, 90000),
      env,
      configPath,
      fetchImpl,
      proxyPool,
      proxyResolver,
      singboxPath,
      now,
      run: async ({ call, accessToken, fetchImpl: accountFetch }) => {
        const { tools, nextId } = await listAllMcpTools(call, { startId: 2 });
        const sfxTool = pickToolByNames(tools, [
          /^text_to_sound_effects$/,
          /sound_effect/,
          /sound.*gen/,
          /^creative_generate_in_flow$/,
          /sfx/,
        ]);
        if (!sfxTool) {
          throw new ElevenLabsError('ElevenLabs MCP 未暴露音效生成工具', { status: 502, code: 'mcp_tool_missing' });
        }
        let toolArgs;
        if (sfxTool.name === 'creative_generate_in_flow') {
          toolArgs = {
            node_type: 'sfx',
            model_id: 'eleven_text_to_sound_v3',
            prompt: cleanText,
            generations_count: 1,
          };
          const modelParams = {};
          if (durationSeconds !== undefined && durationSeconds !== null && Number.isFinite(Number(durationSeconds))) {
            modelParams.duration_secs = Number(durationSeconds);
          }
          if (promptInfluence !== undefined && promptInfluence !== null && Number.isFinite(Number(promptInfluence))) {
            modelParams.prompt_influence = Number(promptInfluence);
          }
          if (Object.keys(modelParams).length > 0) {
            toolArgs.model_parameters = modelParams;
          }
        } else {
          toolArgs = mapArgsToSchema(sfxTool.inputSchema, [
            [['text', 'prompt', 'description'], cleanText],
            [['duration_seconds', 'duration'], durationSeconds !== undefined ? Number(durationSeconds) : undefined],
            [['prompt_influence'], promptInfluence !== undefined ? Number(promptInfluence) : undefined],
          ]);
        }
        const called = await call('tools/call', { name: sfxTool.name, arguments: toolArgs }, nextId);
        const toolResult = called.result;
        if (toolResult?.isError) {
          const errText = extractMcpToolErrorText(toolResult) || 'ElevenLabs MCP 音效生成失败';
          const classified = classifyApiError(0, { code: '', message: errText });
          throw new ElevenLabsError(errText, {
            status: classified.kind === 'quota_exceeded' ? 402 : 400,
            code: classified.kind,
            retryable: classified.retryable,
            accountFault: classified.accountFault,
            detail: toolResult,
          });
        }
        const structured = parseMcpStructuredPayload(toolResult);
        if (structured?.flow_id && (Array.isArray(structured.session_ids) || structured.session_id)) {
          const flowMedia = await resolveCreativeFlowAudio({
            call,
            startPayload: structured,
            accessToken,
            fetchImpl: accountFetch,
            timeoutMs,
            startId: nextId + 1,
          });
          if (flowMedia) {
            return {
              buffer: flowMedia.buffer,
              contentType: flowMedia.contentType,
              characterCost: flowMedia.credits,
              toolName: sfxTool.name,
            };
          }
        }
        const media = await extractAudioFromMcpResult(toolResult, { accessToken, fetchImpl: accountFetch, timeoutMs: 30000 });
        if (!media) {
          throw new ElevenLabsError(`ElevenLabs MCP 工具「${sfxTool.name}」未返回可下载音频数据`, { status: 502, code: 'mcp_no_audio', detail: toolResult });
        }
        return { buffer: media.buffer, contentType: media.contentType, characterCost: null, toolName: sfxTool.name };
      },
    });
    return {
      buffer: result.buffer,
      contentType: result.contentType || 'audio/mpeg',
      characterCost: result.characterCost,
      mode: 'mcp',
      toolName: result.toolName,
      account: {
        id: account.id,
        label: account.label,
        remaining: account.quota?.remaining ?? null,
      },
      attempted,
    };
  }

  const payload = { text: cleanText };
  if (durationSeconds !== undefined && durationSeconds !== null && Number.isFinite(Number(durationSeconds))) {
    payload.duration_seconds = Number(durationSeconds);
  }
  if (promptInfluence !== undefined && promptInfluence !== null && Number.isFinite(Number(promptInfluence))) {
    payload.prompt_influence = Number(promptInfluence);
  }
  const { result, account, attempted } = await performElevenLabsRequest({
    method: 'POST',
    apiPath: '/v1/sound-generation',
    headers: { Accept: 'audio/mpeg' },
    body: payload,
    responseType: 'buffer',
    requiredChars,
    deductChars: true,
    accountId,
    refreshStale,
    timeoutMs,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
  });
  return {
    buffer: result.buffer,
    contentType: result.contentType || 'audio/mpeg',
    characterCost: result.characterCost ?? requiredChars,
    mode: 'api',
    account: {
      id: account.id,
      label: account.label,
      remaining: account.quota?.remaining ?? null,
    },
    attempted,
  };
}

export async function listVoices({
  mode = null,
  accountId = null,
  refreshStale = true,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
} = {}) {
  const store = resolveAccountStore({ env, configPath });
  const effectiveMode = normalizeMode(mode || store.mode || DEFAULT_MODE);

  if (effectiveMode === 'mcp') {
    const { result, account, attempted } = await callMcpWithFailover({
      requiredChars: 0,
      accountId,
      refreshStale,
      timeoutMs: 25000,
      env,
      configPath,
      fetchImpl,
      proxyPool,
      proxyResolver,
      singboxPath,
      now,
      run: async ({ call }) => {
        const { tools, nextId } = await listAllMcpTools(call, { startId: 2 });
        const voiceTool = pickToolByNames(tools, [/^creative_list_voices$/, /^search_voices$/, /^list_voices$/, /^get_voices$/, /voices/]);
        if (!voiceTool) {
          throw new ElevenLabsError('ElevenLabs MCP 未暴露音色查询工具', { status: 502, code: 'mcp_tool_missing' });
        }
        const called = await call('tools/call', { name: voiceTool.name, arguments: {} }, nextId);
        const parsed = parseMcpStructuredPayload(called.result);
        const list = Array.isArray(parsed?.voices) ? parsed.voices : (Array.isArray(parsed) ? parsed : []);
        return {
          voices: list.map(v => ({
            voiceId: v.voice_id || v.voiceId || v.id || '',
            name: v.name || '',
            category: v.category || '',
            labels: v.labels || {},
            previewUrl: v.preview_url || v.previewUrl || '',
          })),
          raw: called.result,
        };
      },
    });
    return {
      voices: result.voices,
      raw: result.raw,
      mode: 'mcp',
      account: { id: account.id, label: account.label },
      attempted,
    };
  }

  const { result, account, attempted } = await performElevenLabsRequest({
    method: 'GET',
    apiPath: '/v1/voices',
    responseType: 'json',
    requiredChars: 0,
    accountId,
    refreshStale,
    timeoutMs: 20000,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
  });
  const voices = Array.isArray(result.data?.voices)
    ? result.data.voices.map(v => ({
      voiceId: v.voice_id,
      name: v.name,
      category: v.category || '',
      labels: v.labels || {},
      previewUrl: v.preview_url || '',
    }))
    : [];
  return {
    voices,
    mode: 'api',
    account: { id: account.id, label: account.label },
    attempted,
  };
}

export async function listModels({
  accountId = null,
  refreshStale = true,
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  now = Date.now(),
} = {}) {
  const { result, account, attempted } = await performElevenLabsRequest({
    method: 'GET',
    apiPath: '/v1/models',
    responseType: 'json',
    requiredChars: 0,
    accountId,
    refreshStale,
    timeoutMs: 20000,
    env,
    configPath,
    fetchImpl,
    proxyPool,
    proxyResolver,
    singboxPath,
    now,
  });
  const raw = Array.isArray(result.data) ? result.data : [];
  const models = raw.map(m => ({
    modelId: m.model_id,
    name: m.name,
    canDoTextToSpeech: Boolean(m.can_do_text_to_speech),
    description: m.description || '',
    tokenCostFactor: m.token_cost_factor ?? null,
  }));
  return {
    models,
    account: { id: account.id, label: account.label },
    attempted,
  };
}

export function parseImportText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴或选择包含 ElevenLabs API Key 或配置的内容');

  // 1. JSON (multi-account export, array of accounts, or single-key object)
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      const accounts = parsed
        .map((item, idx) => typeof item === 'string'
          ? { label: `导入账户 ${idx + 1}`, apiKey: item.trim() }
          : {
            id: item?.id,
            label: item?.label ?? item?.name,
            apiKey: String(item?.api_key ?? item?.apiKey ?? item?.key ?? '').trim(),
            oauth: normalizeOAuth(item?.oauth),
            proxy: normalizeAccountProxy(item?.proxy),
            enabled: item?.enabled !== false,
            expiresAt: item?.expires_at ?? item?.expiresAt ?? null,
          })
        .filter(item => item.apiKey || item.oauth || item.proxy);
      if (accounts.length) return { accounts };
    } else if (parsed && typeof parsed === 'object') {
      const mode = parsed.mode ? normalizeMode(parsed.mode) : undefined;
      const baseUrl = parsed.base_url ?? parsed.baseUrl ?? parsed.ELEVENLABS_BASE_URL;
      const mcpUrl = parsed.mcp_url ?? parsed.mcpUrl ?? parsed.ELEVENLABS_MCP_URL;
      const mcpClientId = parsed.mcp_client_id ?? parsed.mcpClientId ?? parsed.ELEVENLABS_MCP_CLIENT_ID;
      if (Array.isArray(parsed.accounts)) {
        const accounts = parsed.accounts
          .map((item, idx) => ({
            id: item?.id,
            label: item?.label ?? item?.name ?? `导入账户 ${idx + 1}`,
            apiKey: String(item?.api_key ?? item?.apiKey ?? item?.key ?? '').trim(),
            oauth: normalizeOAuth(item?.oauth),
            proxy: normalizeAccountProxy(item?.proxy),
            enabled: item?.enabled !== false,
            expiresAt: item?.expires_at ?? item?.expiresAt ?? null,
          }))
          .filter(item => item.apiKey || item.oauth || item.proxy);
        if (accounts.length) return { mode, baseUrl, mcpUrl, mcpClientId, accounts };
      }
      const key = parsed.api_key ?? parsed.apiKey ?? parsed.xi_api_key ?? parsed.ELEVENLABS_API_KEY;
      const oauth = normalizeOAuth(parsed.oauth || (parsed.access_token || parsed.refresh_token ? parsed : null));
      const proxy = normalizeAccountProxy(parsed.proxy);
      if (key || oauth) {
        return {
          mode,
          baseUrl,
          mcpUrl,
          mcpClientId,
          accounts: [{
            label: parsed.label ?? parsed.name ?? '',
            apiKey: key ? String(key).trim() : '',
            oauth,
            proxy,
            enabled: parsed.enabled !== false,
            expiresAt: parsed.expires_at ?? parsed.expiresAt ?? null,
          }],
        };
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (/^[{\[]/.test(text)) throw new Error("ElevenLabs 配置 JSON 格式无效");
  }

  // 2. .env / key=value / multi-line raw keys
  let baseUrl;
  let mcpUrl;
  let mode;
  const accounts = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/i, '');
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.\u4e00-\u9fa5 -]+?)\s*[:=]\s*(.+)$/);
    if (match) {
      const k = match[1].trim();
      const kLower = k.toLowerCase();
      const val = match[2].trim().replace(/^['"]|['"]$/g, '');
      if (['elevenlabs_base_url', 'base_url', 'baseurl'].includes(kLower)) {
        baseUrl = val;
      } else if (['elevenlabs_mcp_url', 'mcp_url'].includes(kLower)) {
        mcpUrl = val;
      } else if (['elevenlabs_mode', 'mode'].includes(kLower)) {
        mode = normalizeMode(val);
      } else if (['elevenlabs_api_key', 'xi_api_key', 'api_key', 'apikey', 'token'].includes(kLower) || kLower.startsWith('elevenlabs_api_key')) {
        if (val) accounts.push({ label: kLower.startsWith('elevenlabs_api_key_') ? k.slice('elevenlabs_api_key_'.length) : '', apiKey: val });
      } else if (val && !/\s/.test(val) && val.length >= 16) {
        accounts.push({ label: k, apiKey: val });
      }
    } else if (!/\s/.test(line) && line.length >= 16) {
      accounts.push({ label: '', apiKey: line });
    }
  }

  if (accounts.length > 0) {
    return { mode, baseUrl, mcpUrl, accounts };
  }

  throw new Error('未能识别 ElevenLabs 配置或 API Key，请提供 JSON、.env 或每行一个 API Key');
}
