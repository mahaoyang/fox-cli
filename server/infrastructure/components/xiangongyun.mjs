import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BUILTIN_XIANGONGYUN_ID = 'builtin:xiangongyun';
const DEFAULT_BASE_URL = 'https://api.xiangongyun.com';

export function getXiangongyunConfigPath(env = process.env) {
  const override = String(env.XIANGONGYUN_CONFIG_FILE || '').trim();
  if (override) {
    return override.startsWith('~') ? path.join(os.homedir(), override.slice(1)) : path.resolve(override);
  }
  const xdg = String(env.XDG_CONFIG_HOME || '').trim();
  const root = xdg || path.join(os.homedir(), '.config');
  return path.join(root, 'xiangongyun', 'config.json');
}

export function xiangongyunAgentEnv(base = process.env) {
  return { XIANGONGYUN_CONFIG_FILE: getXiangongyunConfigPath({ ...process.env, ...base }) };
}

function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function readConfigFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfigFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

export function getXiangongyunConfig() {
  const filePath = getXiangongyunConfigPath();
  const data = readConfigFile(filePath);
  const fileKey = String(data.api_key || '').trim();
  const envKey = String(process.env.XIANGONGYUN_API_KEY || '').trim();
  const baseUrl = String(data.base_url || process.env.XIANGONGYUN_BASE_URL || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const fileConfigured = Boolean(fileKey);
  const envConfigured = Boolean(envKey);
  return {
    configPath: filePath,
    baseUrl,
    configured: fileConfigured || envConfigured,
    source: fileConfigured ? 'file' : envConfigured ? 'env' : 'none',
    apiKeyMasked: fileConfigured ? maskSecret(fileKey) : envConfigured ? maskSecret(envKey) : '',
  };
}

export function exportXiangongyunConfig() {
  const filePath = getXiangongyunConfigPath();
  const data = readConfigFile(filePath);
  const key = String(data.api_key || process.env.XIANGONGYUN_API_KEY || '').trim();
  if (!key) throw new Error('仙宫云尚未配置');
  const baseUrl = String(data.base_url || process.env.XIANGONGYUN_BASE_URL || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  return { api_key: key, base_url: baseUrl };
}

export function saveXiangongyunConfig({ apiKey, baseUrl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('请填写仙宫云 API Key');
  }
  const filePath = getXiangongyunConfigPath();
  const data = readConfigFile(filePath);
  data.api_key = key;
  data.base_url = String(baseUrl || data.base_url || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  writeConfigFile(filePath, data);
  return getXiangongyunConfig();
}

export function parseXiangongyunImportText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴或选择包含仙宫云 API Key 的内容');

  // 1. Try JSON
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const key = parsed.api_key ?? parsed.apiKey ?? parsed.ApiKey ?? parsed.token ?? parsed.access_token ?? parsed.XIANGONGYUN_API_KEY;
      const baseUrl = parsed.base_url ?? parsed.baseUrl ?? parsed.XIANGONGYUN_BASE_URL;
      if (key) {
        return {
          apiKey: String(key).trim(),
          baseUrl: baseUrl ? String(baseUrl).trim() : undefined,
        };
      }
    }
  } catch {
    // not JSON, continue
  }

  // 2. Try key=value / export / Key: Value lines
  let apiKey = '';
  let baseUrl = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/i, '');
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (['xiangongyun_api_key', 'api_key', 'apikey', 'token', 'access_token'].includes(key)) {
      apiKey = val;
    } else if (['xiangongyun_base_url', 'base_url', 'baseurl'].includes(key)) {
      baseUrl = val;
    }
  }
  if (apiKey) {
    return { apiKey, baseUrl: baseUrl || undefined };
  }

  // 3. Single-line raw token fallback
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 1 && !/\s/.test(lines[0]) && lines[0].length >= 8) {
    return { apiKey: lines[0] };
  }

  throw new Error('未能识别仙宫云 API Key，请提供包含 api_key / token 的 JSON 或文本');
}

export function importXiangongyunConfig({ text } = {}) {
  const parsed = parseXiangongyunImportText(text);
  return saveXiangongyunConfig(parsed);
}

export function clearXiangongyunConfig() {
  const filePath = getXiangongyunConfigPath();
  if (!fs.existsSync(filePath)) return getXiangongyunConfig();
  const data = readConfigFile(filePath);
  delete data.api_key;
  writeConfigFile(filePath, data);
  return getXiangongyunConfig();
}

function publishSkill({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'xiangongyun');
  const skillPath = path.join(homeDir, 'SKILL.md');
  const bundledPath = ROOT ? path.join(ROOT, 'vendor', 'xiangongyun', 'SKILL.md') : '';

  try {
    if (bundledPath && fs.existsSync(bundledPath)) {
      fs.mkdirSync(homeDir, { recursive: true });
      const content = fs.readFileSync(bundledPath, 'utf8');
      if (!fs.existsSync(skillPath) || fs.readFileSync(skillPath, 'utf8') !== content) {
        fs.writeFileSync(skillPath, content, 'utf8');
      }
    }
  } catch {
    // ignore sync errors
  }
}

export function getBuiltinXiangongyunTool({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'xiangongyun');
  const skillPath = path.join(homeDir, 'SKILL.md');
  const bundledPath = ROOT ? path.join(ROOT, 'vendor', 'xiangongyun', 'SKILL.md') : '';

  const effectiveSkillPath = fs.existsSync(skillPath) ? skillPath : (bundledPath && fs.existsSync(bundledPath) ? bundledPath : '');
  return {
    id: BUILTIN_XIANGONGYUN_ID,
    name: 'xiangongyun',
    displayName: '仙宫云',
    path: fs.existsSync(homeDir) ? homeDir : path.dirname(effectiveSkillPath || homeDir),
    description: '管理仙宫云 GPU 算力资源（实例列表、详情、部署、私有镜像、账号查询）',
    contractPath: effectiveSkillPath,
    exists: Boolean(effectiveSkillPath),
    builtin: true,
  };
}

export function createXiangongyunComponent(paths) {
  publishSkill(paths);
  return {
    id: BUILTIN_XIANGONGYUN_ID,
    describe: () => getBuiltinXiangongyunTool(paths),
    settings: {
      key: 'xiangongyun-config',
      read: getXiangongyunConfig,
      save: saveXiangongyunConfig,
      import: importXiangongyunConfig,
      export: exportXiangongyunConfig,
      clear: clearXiangongyunConfig,
    },
  };
}
