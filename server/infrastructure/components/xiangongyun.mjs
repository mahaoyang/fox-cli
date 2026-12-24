import fs from 'node:fs';
import { describeBundledTool, publishBundledFiles } from './shared/bundled-skill.mjs';
import { maskSecret, parseAssignments, parseJsonObject, parseSingleToken, toolConfigPath, writeToolConfig } from './shared/tool-config.mjs';

const BUILTIN_XIANGONGYUN_ID = 'builtin:xiangongyun';
const DEFAULT_BASE_URL = 'https://api.xiangongyun.com';

const getXiangongyunConfigPath = (env = process.env) => toolConfigPath(env, 'XIANGONGYUN_CONFIG_FILE', 'xiangongyun');

export function xiangongyunAgentEnv(base = process.env) {
  return { XIANGONGYUN_CONFIG_FILE: getXiangongyunConfigPath({ ...process.env, ...base }) };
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

function getXiangongyunConfig() {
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

function exportXiangongyunConfig() {
  const filePath = getXiangongyunConfigPath();
  const data = readConfigFile(filePath);
  const key = String(data.api_key || process.env.XIANGONGYUN_API_KEY || '').trim();
  if (!key) throw new Error('仙宫云尚未配置');
  const baseUrl = String(data.base_url || process.env.XIANGONGYUN_BASE_URL || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  return { api_key: key, base_url: baseUrl };
}

function saveXiangongyunConfig({ apiKey, baseUrl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('请填写仙宫云 API Key');
  }
  const filePath = getXiangongyunConfigPath();
  const data = readConfigFile(filePath);
  data.api_key = key;
  data.base_url = String(baseUrl || data.base_url || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  writeToolConfig(filePath, data);
  return getXiangongyunConfig();
}

function parseXiangongyunImportText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴或选择包含仙宫云 API Key 的内容');

  const parsed = parseJsonObject(text);
  if (parsed) {
    const key = parsed.api_key ?? parsed.apiKey ?? parsed.ApiKey ?? parsed.token ?? parsed.access_token ?? parsed.XIANGONGYUN_API_KEY;
    const baseUrl = parsed.base_url ?? parsed.baseUrl ?? parsed.XIANGONGYUN_BASE_URL;
    if (key) {
      return {
        apiKey: String(key).trim(),
        baseUrl: baseUrl ? String(baseUrl).trim() : undefined,
      };
    }
  }

  const { apiKey, baseUrl } = parseAssignments(text, {
    apiKey: ['xiangongyun_api_key', 'api_key', 'apikey', 'token', 'access_token'],
    baseUrl: ['xiangongyun_base_url', 'base_url', 'baseurl'],
  });
  if (apiKey) {
    return { apiKey, baseUrl: baseUrl || undefined };
  }

  const token = parseSingleToken(text);
  if (token) return { apiKey: token };

  throw new Error('未能识别仙宫云 API Key，请提供包含 api_key / token 的 JSON 或文本');
}

function importXiangongyunConfig({ text } = {}) {
  const parsed = parseXiangongyunImportText(text);
  return saveXiangongyunConfig(parsed);
}

function clearXiangongyunConfig() {
  const filePath = getXiangongyunConfigPath();
  if (!fs.existsSync(filePath)) return getXiangongyunConfig();
  const data = readConfigFile(filePath);
  delete data.api_key;
  writeToolConfig(filePath, data);
  return getXiangongyunConfig();
}

const describe = paths => describeBundledTool({
  ...paths, id: BUILTIN_XIANGONGYUN_ID, name: 'xiangongyun', displayName: '仙宫云',
  description: '管理仙宫云 GPU 算力资源（实例列表、详情、部署、私有镜像、账号查询）',
});

export function createXiangongyunComponent(paths) {
  publishBundledFiles({ ...paths, name: 'xiangongyun' });
  return {
    extendEnvironment: xiangongyunAgentEnv,
    id: BUILTIN_XIANGONGYUN_ID,
    describe: () => describe(paths),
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
