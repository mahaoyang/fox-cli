import path from 'node:path';
import fs from 'node:fs';
import { readJson, writeJson } from '../persistence/json.mjs';
export function deepseekCredentials(home, provider = 'deepseek') { return readJson(path.join(home, `.${provider}`, 'auth.json'), {}); }
export function saveDeepseekCredentials(home, apiKey, provider = 'deepseek') {
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4096 || /\s/.test(apiKey.trim())) throw new Error(`${provider === 'ccr' ? 'CCR' : 'DeepSeek'} API Key 格式无效`);
  fs.mkdirSync(path.join(home, `.${provider}`), { recursive: true, mode: 0o700 });
  writeJson(path.join(home, `.${provider}`, 'auth.json'), { apiKey: apiKey.trim() });
}

export function ccrOrigin(value) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请输入 CCR 服务根地址。远程服务须使用 HTTPS');
  }
  return url.origin;
}
