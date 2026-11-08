import path from 'node:path';
import fs from 'node:fs';
import { readJson, writeJson } from '../persistence/json.mjs';
export function deepseekCredentials(home) { return readJson(path.join(home, '.deepseek', 'auth.json'), {}); }
export function saveDeepseekCredentials(home, apiKey) {
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4096 || /\s/.test(apiKey.trim())) throw new Error('DeepSeek API Key 格式无效');
  fs.mkdirSync(path.join(home, '.deepseek'), { recursive: true, mode: 0o700 });
  writeJson(path.join(home, '.deepseek', 'auth.json'), { apiKey: apiKey.trim() });
}
