import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copySettings } from './creation-settings.mjs';

const codexFiles = ['auth.json', 'config.toml'];
const kiroDatabases = ['.local/share/kiro-cli/data.sqlite3', 'AppData/Local/kiro-cli/data.sqlite3', 'AppData/Roaming/kiro-cli/data.sqlite3'];

export function exportProfile(item, home) {
  const result = { name: item.name, provider: item.provider || 'kiro', settings: copySettings(item.settings), proxyUri: item.proxyUri || '', proxyEnabled: item.proxyEnabled !== false };
  if (result.provider === 'codex') {
    result.files = {};
    for (const name of codexFiles) {
      const file = path.join(home, '.codex', name);
      if (fs.existsSync(file)) result.files[name] = fs.readFileSync(file, 'utf8');
    }
  } else {
    result.credentials = [];
    for (const relative of kiroDatabases) {
      const file = path.join(home, relative);
      if (!fs.existsSync(file)) continue;
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_kv'").get()) {
          const rows = db.prepare('SELECT key, value FROM auth_kv').all();
          if (rows.length) { result.credentials = rows; break; }
        }
      } finally { db.close(); }
    }
  }
  return result;
}

export function validateProfileBundle(bundle) {
  if (bundle?.format !== 'fox-cli-profiles' || bundle.version !== 1 || !Array.isArray(bundle.profiles) || !bundle.profiles.length || bundle.profiles.length > 200) throw new Error('不是受支持的 Fox CLI 配置文件');
  return bundle.profiles.map(value => {
    if (!value || !['kiro', 'codex'].includes(value.provider) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 48 || typeof value.proxyUri !== 'string' || value.proxyUri.length > 1000000 || typeof value.proxyEnabled !== 'boolean') throw new Error('配置内容无效');
    const profile = { name: value.name.trim(), provider: value.provider, proxyUri: value.proxyUri, proxyEnabled: value.proxyEnabled, settings: copySettings({}, value.settings) };
    if (value.provider === 'codex') {
      if (!value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('Codex 登录配置无效');
      profile.files = {};
      for (const name of codexFiles) if (value.files[name] !== undefined) {
        if (typeof value.files[name] !== 'string' || value.files[name].length > 2000000) throw new Error('Codex 登录配置无效');
        if (name === 'auth.json') JSON.parse(value.files[name]);
        profile.files[name] = value.files[name];
      }
    } else {
      if (!Array.isArray(value.credentials) || value.credentials.length > 1000 || value.credentials.some(row => typeof row?.key !== 'string' || !(typeof row.value === 'string' || row.value === null))) throw new Error('Kiro 登录配置无效');
      if (new Set(value.credentials.map(row => row.key)).size !== value.credentials.length) throw new Error('Kiro 登录配置存在重复项');
      profile.credentials = value.credentials;
    }
    return profile;
  });
}

export function restoreProfile(profile, home) {
  if (profile.provider === 'codex') {
    const dir = path.join(home, '.codex');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [name, content] of Object.entries(profile.files)) fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
  } else if (profile.credentials.length) {
    const file = path.join(home, kiroDatabases[0]);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(file);
    try {
      db.exec('BEGIN; CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT);');
      const insert = db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
      for (const row of profile.credentials) insert.run(row.key, row.value);
      db.exec('COMMIT');
    } finally { db.close(); }
    fs.chmodSync(file, 0o600);
  }
}
