import path from 'node:path';
import fs from 'node:fs';
import { readJson, writeJson } from '../persistence/json.mjs';
export function factoryCredentials(home) { return readJson(path.join(home, '.factory', 'fox-credentials.json'), {}); }
export function saveFactoryCredentials(home, apiKey) {
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4096 || /\s/.test(apiKey.trim())) throw new Error('Factory API Key 格式无效');
  fs.mkdirSync(path.join(home, '.factory'), { recursive: true, mode: 0o700 });
  writeJson(path.join(home, '.factory', 'fox-credentials.json'), { apiKey: apiKey.trim() });
}
