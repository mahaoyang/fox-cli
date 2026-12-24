import { readJson } from '../persistence/json.mjs';
import fs from 'node:fs';
import { describeBundledTool, publishBundledFiles } from './shared/bundled-skill.mjs';
import { maskSecret, parseAssignments, parseJsonObject, parseSingleToken, toolConfigPath, writeToolConfig } from './shared/tool-config.mjs';

const BUILTIN_FISH_AUDIO_ID = 'builtin:fish-audio';
const DEFAULT_BASE_URL = 'https://api.fish.audio';

const getFishAudioConfigPath = (env = process.env) => toolConfigPath(env, 'FISH_AUDIO_CONFIG_FILE', 'fish-audio');

function readConfigFile(filePath) {
  const data = readJson(filePath, {});
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Fish Audio 配置格式无效');
  return data;
}

function resolveFishAudioCredentials(env = process.env) {
  const filePath = getFishAudioConfigPath(env);
  const data = readConfigFile(filePath);
  const fileKey = String(data.api_key || '').trim();
  const envKey = String(env.FISH_AUDIO_API_KEY || '').trim();
  const apiKey = fileKey || envKey;
  const baseUrl = String(data.base_url || env.FISH_AUDIO_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  return {
    configPath: filePath,
    apiKey,
    baseUrl,
    source: fileKey ? 'file' : envKey ? 'env' : 'none',
  };
}

export function fishAudioAgentEnv(base = process.env) {
  const merged = { ...process.env, ...base };
  const creds = resolveFishAudioCredentials(merged);
  const out = { FISH_AUDIO_CONFIG_FILE: creds.configPath };
  if (creds.apiKey) out.FISH_AUDIO_API_KEY = creds.apiKey;
  if (creds.baseUrl && creds.baseUrl !== DEFAULT_BASE_URL) out.FISH_AUDIO_BASE_URL = creds.baseUrl;
  return out;
}

function getFishAudioConfig() {
  const creds = resolveFishAudioCredentials();
  return {
    configPath: creds.configPath,
    baseUrl: creds.baseUrl,
    configured: Boolean(creds.apiKey),
    source: creds.source,
    apiKeyMasked: maskSecret(creds.apiKey),
  };
}

function exportFishAudioConfig() {
  const creds = resolveFishAudioCredentials();
  if (!creds.apiKey) throw new Error('Fish Audio 尚未配置');
  return {
    api_key: creds.apiKey,
    base_url: creds.baseUrl,
  };
}

function saveFishAudioConfig({ apiKey, baseUrl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('请填写 Fish Audio API Key');
  }
  const filePath = getFishAudioConfigPath();
  const data = readConfigFile(filePath);
  data.api_key = key;
  data.base_url = String(baseUrl || data.base_url || DEFAULT_BASE_URL).trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  delete data.updated_at;
  writeToolConfig(filePath, data);
  return getFishAudioConfig();
}

function parseFishAudioImportText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴或选择包含 Fish Audio API Key 的内容');

  const parsed = parseJsonObject(text);
  if (parsed) {
    const key = parsed.api_key ?? parsed.apiKey ?? parsed.ApiKey ?? parsed.token ?? parsed.FISH_AUDIO_API_KEY;
    const baseUrl = parsed.base_url ?? parsed.baseUrl ?? parsed.FISH_AUDIO_BASE_URL;
    if (key) {
      return {
        apiKey: String(key).trim(),
        baseUrl: baseUrl ? String(baseUrl).trim() : undefined,
      };
    }
  }

  const { apiKey, baseUrl } = parseAssignments(text, {
    apiKey: ['fish_audio_api_key', 'api_key', 'apikey', 'token'],
    baseUrl: ['fish_audio_base_url', 'base_url', 'baseurl'],
  });
  if (apiKey) {
    return { apiKey, baseUrl: baseUrl || undefined };
  }

  const token = parseSingleToken(text);
  if (token) return { apiKey: token };

  throw new Error('未能识别 Fish Audio API Key，请提供包含 api_key 的 JSON、.env 或单行 Key');
}

function importFishAudioConfig({ text } = {}) {
  const parsed = parseFishAudioImportText(text);
  return saveFishAudioConfig(parsed);
}

function clearFishAudioConfig() {
  const filePath = getFishAudioConfigPath();
  if (!fs.existsSync(filePath)) return getFishAudioConfig();
  const data = readConfigFile(filePath);
  delete data.api_key;
  delete data.updated_at;
  writeToolConfig(filePath, data);
  return getFishAudioConfig();
}

async function testFishAudioConnection({ fetchImpl = fetch } = {}) {
  const creds = resolveFishAudioCredentials();
  if (!creds.apiKey) {
    throw new Error('尚未配置 Fish Audio API Key');
  }
  const resp = await fetchImpl(`${creds.baseUrl}/model?page_size=1`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${creds.apiKey}` },
    signal: AbortSignal.timeout(15000),
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('Fish Audio API Key 验证失败，请在设置 → 第三方服务 → Fish Audio 更换新 Key');
  }
  if (!resp.ok) {
    throw new Error(`Fish Audio 连接失败（HTTP ${resp.status}）`);
  }
  return { ok: true, status: resp.status };
}

async function synthesizeFishAudioPreview({ referenceId, text, model = 's1', fetchImpl = fetch } = {}) {
  const creds = resolveFishAudioCredentials();
  if (!creds.apiKey) {
    throw new Error('尚未配置 Fish Audio API Key，请先在设置 → 第三方服务 → Fish Audio 中配置');
  }
  const cleanText = String(text || '').trim() || '你好，这是一段 Fish Audio 音色试听。';
  const payload = {
    text: cleanText.slice(0, 200),
    format: 'mp3',
  };
  const ref = String(referenceId || '').trim();
  if (ref) payload.reference_id = ref;

  const resp = await fetchImpl(`${creds.baseUrl}/v1/tts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      'Content-Type': 'application/json',
      model: String(model || 's1').trim() || 's1',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('Fish Audio API Key 验证失败，请在设置 → 第三方服务 → Fish Audio 更换新 Key');
  }
  if (!resp.ok) {
    let detail = '';
    try { detail = (await resp.text()).slice(0, 160); } catch { /* ignore */ }
    throw new Error(`Fish Audio 试听失败（HTTP ${resp.status}${detail ? `: ${detail}` : ''}）`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  return { buffer: buf, contentType: resp.headers.get('content-type') || 'audio/mpeg' };
}

function createFishAudioRoutes() {
  return async ({ req, res, url, body, sendJson }) => {
    if (url.pathname === '/api/fish-audio/test' && req.method === 'POST') {
      try {
        return sendJson(res, 200, await testFishAudioConnection());
      } catch (error) {
        return sendJson(res, 400, { error: error.message || '连接测试失败' });
      }
    }
    if (url.pathname === '/api/fish-audio/preview' && req.method === 'POST') {
      try {
        const payload = await body(req);
        const { buffer, contentType } = await synthesizeFishAudioPreview(payload || {});
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': buffer.length,
          'Cache-Control': 'no-store',
        });
        res.end(buffer);
        return true;
      } catch (error) {
        return sendJson(res, 400, { error: error.message || '试听失败' });
      }
    }
    return undefined;
  };
}

const describe = paths => describeBundledTool({
  ...paths, id: BUILTIN_FISH_AUDIO_ID, name: 'fish-audio', displayName: 'Fish Audio',
  description: 'Fish Audio 语音合成（TTS）与频道音色管理，支持音色试听',
});

export function createFishAudioComponent(paths) {
  publishBundledFiles({ ...paths, name: 'fish-audio' });
  return {
    extendEnvironment: fishAudioAgentEnv,
    id: BUILTIN_FISH_AUDIO_ID,
    route: createFishAudioRoutes(),
    describe: () => describe(paths),
    settings: {
      key: 'fish-audio-config',
      read: getFishAudioConfig,
      save: saveFishAudioConfig,
      import: importFishAudioConfig,
      export: exportFishAudioConfig,
      clear: clearFishAudioConfig,
    },
  };
}
