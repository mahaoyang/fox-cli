import { ccrOrigin, deepseekCredentials, saveDeepseekCredentials } from '../providers/deepseek-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { kiroDatabases, restoreKiroCredentials } from '../providers/kiro-credentials.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';

const codexFiles = ['auth.json', 'config.toml'];

export function exportProfile(item, home) {
  const result = { name: item.name, provider: item.provider || 'kiro', settings: copySettings(item.settings), settingsSource: item.settingsSource, proxyUri: item.proxyUri || '', proxyEnabled: item.proxyEnabled !== false };
  if (['deepseek', 'ccr'].includes(result.provider)) {
    if (result.provider === 'ccr') result.ccrUrl = item.ccrUrl;
    result.apiKey = deepseekCredentials(home, result.provider).apiKey || '';
  } else if (result.provider === 'codex') {
    result.files = {};
    for (const name of codexFiles) {
      const file = path.join(home, '.codex', name);
      if (fs.existsSync(file)) result.files[name] = fs.readFileSync(file, 'utf8');
    }
  } else if (result.provider === 'kiro') {
    result.credentials = [];
    const pending = path.join(home, '.fox-cli', 'kiro-credentials.pending.json');
    if (fs.existsSync(pending)) {
      const rows = JSON.parse(fs.readFileSync(pending, 'utf8'));
      if (Array.isArray(rows)) result.credentials = rows;
    }
    for (const relative of kiroDatabases) {
      if (result.credentials.length) break;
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

export function validateProfileBundleHeader(bundle) {
  if (bundle?.format !== 'fox-cli-profiles' || bundle.version !== 1 || !Array.isArray(bundle.profiles) || !bundle.profiles.length || bundle.profiles.length > 200) throw new Error('不是受支持的 Fox CLI 配置文件');
  return bundle.profiles;
}

export function validateProfileEntry(value) {
  if (!value || !['kiro', 'codex', 'deepseek', 'ccr', 'antigravity', 'claude'].includes(value.provider) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 48 || typeof value.proxyUri !== 'string' || value.proxyUri.length > 1000000 || typeof value.proxyEnabled !== 'boolean') throw new Error('配置内容无效');
  const profile = { name: value.name.trim(), provider: value.provider, proxyUri: value.proxyUri, proxyEnabled: value.proxyEnabled, settings: copySettings({}, value.settings), settingsSource: value.settingsSource === 'global' ? 'global' : 'remembered' };
  if (['deepseek', 'ccr'].includes(value.provider)) {
    if (typeof value.apiKey !== 'string' || !value.apiKey.trim() || value.apiKey.length > 4096 || /\s/.test(value.apiKey.trim())) throw new Error('API Key 无效');
    if (value.provider === 'ccr') profile.ccrUrl = ccrOrigin(value.ccrUrl);
    profile.apiKey = value.apiKey.trim();
  } else if (value.provider === 'codex') {
    if (!value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('Codex 登录配置无效');
    profile.files = {};
    for (const name of codexFiles) if (value.files[name] !== undefined) {
      if (typeof value.files[name] !== 'string' || value.files[name].length > 2000000) throw new Error('Codex 登录配置无效');
      if (name === 'auth.json') JSON.parse(value.files[name]);
      profile.files[name] = value.files[name];
    }
  } else if (value.provider === 'kiro') {
    if (!Array.isArray(value.credentials) || value.credentials.length > 1000 || value.credentials.some(row => typeof row?.key !== 'string' || !(typeof row.value === 'string' || row.value === null))) throw new Error('Kiro 登录配置无效');
    if (new Set(value.credentials.map(row => row.key)).size !== value.credentials.length) throw new Error('Kiro 登录配置存在重复项');
    profile.credentials = value.credentials;
  }
  return profile;
}

export function validateProfileBundle(bundle) {
  return validateProfileBundleHeader(bundle).map(validateProfileEntry);
}

export async function restoreProfile(profile, home, initializeKiro) {
  if (['deepseek', 'ccr'].includes(profile.provider)) {
    saveDeepseekCredentials(home, profile.apiKey, profile.provider);
  } else if (profile.provider === 'codex') {
    const dir = path.join(home, '.codex');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [name, content] of Object.entries(profile.files)) fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
  } else if (profile.provider === 'kiro') {
    await restoreKiroCredentials(home, profile.credentials, initializeKiro);
  }
}
