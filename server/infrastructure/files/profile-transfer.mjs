import { factoryCredentials, saveFactoryCredentials } from '../providers/factory-credentials.mjs';
import { deepseekCredentials, saveDeepseekCredentials } from '../providers/deepseek-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { kiroDatabases, restoreKiroCredentials } from '../providers/kiro-credentials.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';

const codexFiles = ['auth.json', 'config.toml'];

export function exportProfile(item, home) {
  const result = { name: item.name, provider: item.provider || 'kiro', settings: copySettings(item.settings), settingsSource: item.settingsSource, proxyUri: item.proxyUri || '', proxyEnabled: item.proxyEnabled !== false };
  if (result.provider === 'factory') {
    result.apiKey = factoryCredentials(home).apiKey || '';
    if (['auth.v2.file', 'auth.v2.key'].every(name => fs.existsSync(path.join(home, '.factory', name)))) {
      result.files = Object.fromEntries(['auth.v2.file', 'auth.v2.key'].map(name => [name, fs.readFileSync(path.join(home, '.factory', name)).toString('base64')]));
    }
  } else if (result.provider === 'deepseek') {
    result.apiKey = deepseekCredentials(home).apiKey || '';
  } else if (result.provider === 'codex') {
    result.files = {};
    for (const name of codexFiles) {
      const file = path.join(home, '.codex', name);
      if (fs.existsSync(file)) result.files[name] = fs.readFileSync(file, 'utf8');
    }
  } else {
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
  if (!value || !['kiro', 'codex', 'deepseek', 'factory'].includes(value.provider) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 48 || typeof value.proxyUri !== 'string' || value.proxyUri.length > 1000000 || typeof value.proxyEnabled !== 'boolean') throw new Error('配置内容无效');
  const profile = { name: value.name.trim(), provider: value.provider, proxyUri: value.proxyUri, proxyEnabled: value.proxyEnabled, settings: copySettings({}, value.settings), settingsSource: value.settingsSource === 'global' ? 'global' : 'remembered' };
  if (value.provider === 'factory' && !value.apiKey) {
    profile.files = {};
    for (const name of ['auth.v2.file', 'auth.v2.key']) {
      const content = value.files?.[name];
      if (typeof content !== 'string' || !content.length || content.length > 2000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content) || Buffer.from(content, 'base64').toString('base64') !== content) throw new Error('Factory 登录凭据无效');
      profile.files[name] = content;
    }
  } else if (['deepseek', 'factory'].includes(value.provider)) {
    if (typeof value.apiKey !== 'string' || !value.apiKey.trim() || value.apiKey.length > 4096 || /\s/.test(value.apiKey.trim())) throw new Error(`${value.provider === 'factory' ? 'Factory' : 'DeepSeek'} API Key 无效`);
    profile.apiKey = value.apiKey.trim();
  } else if (value.provider === 'codex') {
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
}

export function validateProfileBundle(bundle) {
  return validateProfileBundleHeader(bundle).map(validateProfileEntry);
}

export async function restoreProfile(profile, home, initializeKiro) {
  if (profile.provider === 'factory' && !profile.apiKey) {
    const dir = path.join(home, '.factory');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const name of ['auth.v2.file', 'auth.v2.key']) fs.writeFileSync(path.join(dir, name), Buffer.from(profile.files[name], 'base64'), { mode: 0o600 });
  } else if (['deepseek', 'factory'].includes(profile.provider)) {
    (profile.provider === 'factory' ? saveFactoryCredentials : saveDeepseekCredentials)(home, profile.apiKey);
  } else if (profile.provider === 'codex') {
    const dir = path.join(home, '.codex');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [name, content] of Object.entries(profile.files)) fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
  } else {
    await restoreKiroCredentials(home, profile.credentials, initializeKiro);
  }
}
