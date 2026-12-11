import fs from 'node:fs';

export const DEFAULT_BASE_URL = 'https://haoyangma.com/ops/radar-9f4c2e8a7b1d603e/';

export const DEFAULT_TARGETS = {
  github: 'github/report.md',
  youtube: 'youtube/report.md',
  huggingface: 'huggingface/report.md',
  leaderboards: 'leaderboards/report.md',
  signals: 'signals/report.md',
  news: 'news/report.md',
  media: 'media/index.html',
};

export function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_BASE_URL;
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
  if (fileUser && filePass) {
    return {
      configured: true,
      source: 'file',
      baseUrl: normalizeBaseUrl(fileData.baseUrl || fileData.base_url),
      username: fileUser,
      password: filePass,
    };
  }

  const envUser = String(env.RADAR_USERNAME || '').trim();
  const envPass = String(env.RADAR_PASSWORD || '').trim();
  if (envUser && envPass) {
    return {
      configured: true,
      source: 'env',
      baseUrl: normalizeBaseUrl(env.RADAR_BASE_URL),
      username: envUser,
      password: envPass,
    };
  }

  if (legacyAuthPath && fs.existsSync(legacyAuthPath)) {
    try {
      const parsed = parseKeyValueAuth(fs.readFileSync(legacyAuthPath, 'utf8'));
      if (parsed.username && parsed.password) {
        return {
          configured: true,
          source: 'legacy',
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
