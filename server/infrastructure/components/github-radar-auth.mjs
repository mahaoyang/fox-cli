import fs from 'node:fs';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import https from 'node:https';
import { isIPv4 } from 'node:net';

export function normalizeServerIp(value, baseUrl) {
  const ip = String(value ?? '').trim();
  if (!ip) return '';
  if (!isIPv4(ip)) throw new Error('请填写有效的服务器 IPv4 地址');
  const url = new URL(normalizeBaseUrl(baseUrl));
  if (url.protocol !== 'https:' || url.username || url.password || isIPv4(url.hostname) || url.hostname.startsWith('[')) {
    throw new Error('指定服务器 IP 时，云端地址须使用 HTTPS 域名');
  }
  return ip;
}

export const DEFAULT_TARGETS = {
  github: 'github/report.md',
  youtube: 'youtube/report.md',
  huggingface: 'huggingface/report.md',
  leaderboards: 'leaderboards/report.md',
  signals: 'signals/report.md',
  news: 'news/report.md',
  media: 'media/index.html',
};

export function normalizeBaseUrl(raw, { strict = false } = {}) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const url = URL.parse(s);
  if (!url || url.protocol !== 'https:' || url.username || url.password || s.includes('?') || s.includes('#')) {
    if (!strict) return '';
    throw new Error('请填写有效的 HTTPS 雷达目录地址');
  }
  return s.endsWith('/') ? s : `${s}/`;
}

export function parseKeyValueAuth(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (['url', 'base_url', 'baseurl', 'radar_url'].includes(key)) out.baseUrl = val;
    else if (['serverip', 'server_ip', 'radar_server_ip'].includes(key)) out.serverIp = val;
    else if (['username', 'user', 'radar_user'].includes(key)) out.username = val;
    else if (['password', 'pass', 'radar_password'].includes(key)) out.password = val;
  }
  return out;
}

export function readJsonFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveRadarAuth({ configPath, legacyAuthPath, env = process.env }) {
  const fileData = readJsonFile(configPath);
  const fileUser = String(fileData.username || '').trim();
  const filePass = String(fileData.password || '').trim();
  if (fileUser && filePass && normalizeBaseUrl(fileData.baseUrl || fileData.base_url)) {
    return {
      configured: true,
      source: 'file',
      serverIp: normalizeServerIp(fileData.serverIp, fileData.baseUrl || fileData.base_url),
      baseUrl: normalizeBaseUrl(fileData.baseUrl || fileData.base_url),
      username: fileUser,
      password: filePass,
    };
  }

  const envUser = String(env.RADAR_USERNAME || '').trim();
  const envPass = String(env.RADAR_PASSWORD || '').trim();
  if (envUser && envPass && normalizeBaseUrl(env.RADAR_BASE_URL)) {
    return {
      configured: true,
      source: 'env',
      serverIp: normalizeServerIp(env.RADAR_SERVER_IP, env.RADAR_BASE_URL),
      baseUrl: normalizeBaseUrl(env.RADAR_BASE_URL),
      username: envUser,
      password: envPass,
    };
  }

  if (legacyAuthPath && fs.existsSync(legacyAuthPath)) {
    try {
      const parsed = parseKeyValueAuth(fs.readFileSync(legacyAuthPath, 'utf8'));
      if (parsed.username && parsed.password && normalizeBaseUrl(parsed.baseUrl)) {
        return {
          configured: true,
          source: 'legacy',
          serverIp: normalizeServerIp(parsed.serverIp, parsed.baseUrl),
          baseUrl: normalizeBaseUrl(parsed.baseUrl),
          username: parsed.username,
          password: parsed.password,
        };
      }
    } catch {
      // ignore unreadable legacy file
    }
  }

  return {
    configured: false,
    source: 'none',
    baseUrl: normalizeBaseUrl(fileData.baseUrl || fileData.base_url || env.RADAR_BASE_URL),
    username: '',
    password: '',
  };
}

export function resolveRadarTargetUrl(arg, baseUrl) {
  const raw = String(arg || '').trim();
  if (!raw) throw new Error('缺少主题或相对路径');
  const target = DEFAULT_TARGETS[raw] || raw;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(target) || target.startsWith('//') || target.includes('\\')) {
    throw new Error(`不允许跨域或绝对地址: ${raw}`);
  }
  const relPath = target.replace(/^\/+/, '');
  if (!relPath || relPath.split('/').some(seg => seg === '..')) {
    throw new Error(`路径不允许越出趋势雷达根目录: ${raw}`);
  }
  const base = new URL(normalizeBaseUrl(baseUrl));
  const url = new URL(relPath, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error(`路径越出趋势雷达根目录: ${raw}`);
  }
  return { url, relPath };
}

// Pin only DNS resolution. Host, SNI and certificate verification stay bound to the URL.
export function radarHttpsOptions(url, serverIp) {
  const ip = normalizeServerIp(serverIp, url);
  if (!ip) throw new Error('缺少服务器 IP');
  return {
    agent: false, family: 4, rejectUnauthorized: true,
    lookup: (_host, _options, callback) => callback(null, ip, 4),
  };
}

export async function fetchRadar(url, serverIp, headers) {
  const signal = AbortSignal.timeout(url.pathname.endsWith('.json') ? 300000 : 60000);
  if (!serverIp) return fetch(url, { headers, signal, redirect: 'error' });
  return new Promise((resolve, reject) => {
    https.get(url, { ...radarHttpsOptions(url, serverIp), headers: { ...headers, 'Accept-Encoding': 'gzip' }, signal }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('雷达直连 · HTTP ' + res.statusCode));
        return;
      }
      const chunks = [];
      let size = 0;
      const streams = res.headers['content-encoding'] === 'gzip' ? [res, createGunzip()] : [res];
      pipeline(...streams, async source => {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > 32 * 1024 * 1024) throw new Error('雷达响应超过 32 MiB');
          chunks.push(chunk);
        }
        return new Response(Buffer.concat(chunks));
      }, { signal }).then(resolve, reject);
    }).on('error', reject);
  });
}

export async function readRadarResponse(res, relPath) {
  if (res.headers.get('cf-mitigated') === 'challenge') {
    await res.body?.cancel();
    const ray = res.headers.get('cf-ray');
    throw new Error('Cloudflare 要求浏览器验证，可在趋势雷达设置中填写服务器 IP' + (ray ? ' · Ray ID ' + ray : ''));
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status} ${res.statusText} (${relPath})`);
  }
  return res.text();
}
