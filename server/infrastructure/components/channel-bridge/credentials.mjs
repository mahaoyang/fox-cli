import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../../persistence/atomic-file.mjs';
import { exists } from '../shared/python-venv.mjs';

function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length < 16) return '••••' + s.slice(-2);
  return `${s.slice(0, 6)}••••••${s.slice(-4)}`;
}

const DEFAULT_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function parseOAuthClientConfig(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return null;
    const cfg = parsed.oauth_client || parsed.installed || parsed.web || parsed;
    if (cfg && typeof cfg === 'object' && cfg.client_id && cfg.client_secret) {
      return {
        client_id: String(cfg.client_id),
        client_secret: String(cfg.client_secret),
        token_uri: String(cfg.token_uri || DEFAULT_OAUTH_TOKEN_URI),
      };
    }
  } catch {}
  return null;
}

function extractClientSecretPreview(raw) {
  const cfg = parseOAuthClientConfig(raw);
  if (cfg?.client_id) return `client_id: ${maskSecret(cfg.client_id)}`;
  return 'JSON 已配置';
}

// Platform keys and channel tokens. youtube.json mirrors the active entries for the bridge.
export function createChannelCredentials({ keysDir, tokensDir, ensureDirs }) {
  const platformKeysPath = path.join(keysDir, 'platform-keys.json');
  // Kinds whose legacy file was imported once; deleting the entry later must not bring it back.
  const migrationPath = path.join(keysDir, 'legacy-migrations.json');
  let pending = Promise.resolve();
  // Only public entry points enqueue. Internal calls share the current operation.
  const queued = operation => (...args) => {
    const result = pending.then(() => operation(...args));
    pending = result.catch(() => {});
    return result;
  };

  async function readAllPlatformKeys() {
    await ensureDirs();
    let list = [];
    try {
      const raw = await fs.readFile(platformKeysPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }

    // Auto-import existing standardized youtube.json (Schema v1), or legacy YTAPI.txt / client_secret*.json
    let changed = false;
    const ytCredPath = path.join(keysDir, 'youtube.json');
    if (await exists(ytCredPath)) {
      try {
        const ytCred = JSON.parse(await fs.readFile(ytCredPath, 'utf8'));
        if (ytCred?.api_key && !list.some(k => k.platform === 'youtube' && k.kind === 'api_key')) {
          list.push({
            id: 'yt-api-default',
            platform: 'youtube',
            name: 'YouTube Data API Key',
            fileName: 'youtube.json',
            kind: 'api_key',
            value: String(ytCred.api_key).trim(),
            active: true,
            updatedAt: Date.now(),
          });
          changed = true;
        }
        const oauthCfg = parseOAuthClientConfig(ytCred);
        if (oauthCfg && !list.some(k => k.platform === 'youtube' && k.kind === 'oauth_json')) {
          list.push({
            id: 'yt-oauth-default',
            platform: 'youtube',
            name: 'YouTube OAuth Client',
            fileName: 'youtube.json',
            kind: 'oauth_json',
            value: JSON.stringify(oauthCfg, null, 2),
            active: true,
            updatedAt: Date.now(),
          });
          changed = true;
        }
      } catch {
        // ignore invalid youtube.json
      }
    }

    // A missing or damaged marker only means a legacy file may be imported again.
    const migrated = { ...await fs.readFile(migrationPath, 'utf8').then(JSON.parse).catch(() => null) };
    const hasKind = kind => list.some(k => k.platform === 'youtube' && k.kind === kind);
    const apiKeyPath = path.join(keysDir, 'YTAPI.txt');
    const hasApiKeyFile = await exists(apiKeyPath);
    if (hasApiKeyFile && !migrated.api_key && !hasKind('api_key')) {
      const val = (await fs.readFile(apiKeyPath, 'utf8')).trim();
      if (val) {
        list.push({
          id: 'yt-api-default',
          platform: 'youtube',
          name: 'YouTube Data API Key',
          fileName: 'YTAPI.txt',
          kind: 'api_key',
          value: val,
          active: true,
          updatedAt: Date.now(),
        });
        changed = true;
      }
    }
    const entries = await fs.readdir(keysDir).catch(() => []);
    const clientSecretFile = entries.find(f => f.startsWith('client_secret') && f.endsWith('.json')) || null;
    if (clientSecretFile && !migrated.oauth_json && !hasKind('oauth_json')) {
      const val = (await fs.readFile(path.join(keysDir, clientSecretFile), 'utf8')).trim();
      if (val) {
        list.push({
          id: 'yt-oauth-default',
          platform: 'youtube',
          name: 'Google OAuth client_secret',
          fileName: clientSecretFile,
          kind: 'oauth_json',
          value: val,
          active: true,
          updatedAt: Date.now(),
        });
        changed = true;
      }
    }
    if (changed) {
      await writeAllPlatformKeys(list);
      await syncActiveYoutubeFiles(list);
    }
    // Installs that imported before the marker existed are marked on their first read.
    const imported = Object.entries({ api_key: hasApiKeyFile, oauth_json: clientSecretFile })
      .filter(([kind, file]) => file && !migrated[kind] && hasKind(kind));
    if (imported.length) {
      for (const [kind] of imported) migrated[kind] = true;
      writeAtomic(migrationPath, JSON.stringify(migrated) + '\n');
    }
    return list;
  }

  async function writeAllPlatformKeys(list) {
    await ensureDirs();
    writeAtomic(platformKeysPath, JSON.stringify(list, null, 2) + '\n');
  }

  // The active entry of a kind, or the first one when none is marked.
  const activeKey = (list, kind) => {
    const keys = list.filter(k => k.platform === 'youtube' && k.kind === kind);
    return keys.find(k => k.active) || keys[0];
  };
  function youtubeCredentials(list) {
    const apiKey = activeKey(list, 'api_key')?.value?.trim() || '';
    const secret = activeKey(list, 'oauth_json')?.value;
    const oauthClient = secret ? parseOAuthClientConfig(secret) : null;
    if (!apiKey && !oauthClient) return null;
    return {
      schema_version: 1,
      platform: 'youtube',
      ...(apiKey ? { api_key: apiKey } : {}),
      ...(oauthClient ? { oauth_client: oauthClient } : {}),
    };
  }

  async function syncActiveYoutubeFiles(list) {
    await ensureDirs();
    const ytCredPath = path.join(keysDir, 'youtube.json');
    const payload = youtubeCredentials(list);
    if (payload) writeAtomic(ytCredPath, JSON.stringify(payload, null, 2) + '\n');
    else await fs.rm(ytCredPath, { force: true });
  }

  async function readChannelToken(channelId, platform = 'youtube') {
    for (const candidate of [path.join(tokensDir, platform, `${channelId}.json`), path.join(tokensDir, `${channelId}.json`)]) {
      if (await exists(candidate)) {
        try {
          return JSON.parse(await fs.readFile(candidate, 'utf8'));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  async function writeChannelToken(channelId, tokenData, platform = 'youtube') {
    if (!tokenData || typeof tokenData !== 'object') return;
    const dir = path.join(tokensDir, platform);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, `${channelId}.json`);
    writeAtomic(target, JSON.stringify(tokenData, null, 2) + '\n');
  }

  async function exportYoutubeCredentials() {
    const payload = youtubeCredentials(await readAllPlatformKeys());
    if (!payload) throw new Error('尚未配置 YouTube 凭据');
    return payload;
  }

  async function getCredentialsStatus() {
    const list = await readAllPlatformKeys();
    const youtubeApiKeyConfigured = list.some(k => k.platform === 'youtube' && k.kind === 'api_key' && k.value);
    const youtubeClientSecretConfigured = list.some(k => k.platform === 'youtube' && k.kind === 'oauth_json' && k.value);
    return {
      youtubeApiKeyConfigured,
      youtubeClientSecretConfigured,
      keysDir,
      platformKeys: list.map(k => ({
        id: k.id,
        platform: k.platform || 'other',
        name: k.name || k.id,
        fileName: k.fileName || '',
        kind: k.kind || 'api_key',
        active: Boolean(k.active),
        configured: Boolean(k.value),
        preview: k.kind === 'oauth_json' ? extractClientSecretPreview(k.value) : maskSecret(k.value),
        updatedAt: k.updatedAt || null,
      })),
    };
  }

  async function saveCredentials({ youtubeApiKey, youtubeClientSecret }) {
    if (typeof youtubeApiKey === 'string' && youtubeApiKey.trim()) {
      await savePlatformKey({ platform: 'youtube', kind: 'api_key', name: 'YouTube Data API Key', value: youtubeApiKey.trim(), active: true });
    }
    if (typeof youtubeClientSecret === 'string' && youtubeClientSecret.trim()) {
      await savePlatformKey({ platform: 'youtube', kind: 'oauth_json', name: 'Google OAuth client_secret', value: youtubeClientSecret.trim(), active: true });
    }
    return getCredentialsStatus();
  }

  async function savePlatformKey({ id, platform = 'youtube', name = '', kind = 'api_key', value = '', fileName = '', active = true }) {
    const rawValue = String(value || '').trim();
    if (!rawValue) throw Object.assign(new Error('Key 或配置内容不能为空'), { status: 400 });

    // Support importing a standardized Schema v1 platform credentials JSON (e.g. youtube.json)
    // containing both api_key and/or oauth_client in one paste/drop.
    if (rawValue.startsWith('{') && !id) {
      try {
        const parsed = JSON.parse(rawValue);
        if (parsed && typeof parsed === 'object' && ('schema_version' in parsed || ('api_key' in parsed && 'oauth_client' in parsed))) {
          const targetPlatform = String(parsed.platform || platform || 'youtube').trim().toLowerCase();
          const baseName = String(name || fileName || `${targetPlatform}.json`).trim();
          let imported = false;
          if (typeof parsed.api_key === 'string' && parsed.api_key.trim()) {
            await savePlatformKey({
              platform: targetPlatform,
              kind: 'api_key',
              name: `${baseName} (API Key)`,
              fileName,
              value: parsed.api_key.trim(),
              active,
            });
            imported = true;
          }
          const oauthCfg = parseOAuthClientConfig(parsed);
          if (oauthCfg) {
            await savePlatformKey({
              platform: targetPlatform,
              kind: 'oauth_json',
              name: `${baseName} (OAuth Client)`,
              fileName,
              value: JSON.stringify(oauthCfg, null, 2),
              active,
            });
            imported = true;
          }
          if (imported) return getCredentialsStatus();
        }
      } catch {
        // fall through to normal validation
      }
    }

    const normPlatform = String(platform || 'other').trim().toLowerCase();
    const normKind = String(kind || 'api_key').trim();
    let storedValue = rawValue;
    if (normKind === 'oauth_json') {
      try {
        JSON.parse(rawValue);
      } catch {
        throw Object.assign(new Error('JSON 配置格式不合法'), { status: 400 });
      }
      const normalized = parseOAuthClientConfig(rawValue);
      if (normalized) {
        storedValue = JSON.stringify(normalized, null, 2);
      }
    }

    const list = await readAllPlatformKeys();
    const keyId = String(id || '').trim() || `${normPlatform}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const hasSameGroup = list.some(k => k.platform === normPlatform && k.kind === normKind && k.id !== keyId);
    const shouldActivate = Boolean(active) || !hasSameGroup;

    if (shouldActivate) {
      for (const k of list) {
        if (k.platform === normPlatform && k.kind === normKind) k.active = false;
      }
    }

    const entry = {
      id: keyId,
      platform: normPlatform,
      name: String(name || fileName || `${normPlatform} ${normKind}`).trim(),
      fileName: String(fileName || '').trim(),
      kind: normKind,
      value: storedValue,
      active: shouldActivate,
      updatedAt: Date.now(),
    };
    const idx = list.findIndex(k => k.id === keyId);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    await writeAllPlatformKeys(list);
    if (normPlatform === 'youtube') await syncActiveYoutubeFiles(list);
    return getCredentialsStatus();
  }

  async function activatePlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const target = list.find(k => k.id === id);
    if (!target) throw Object.assign(new Error('未找到对应的平台 Key'), { status: 404 });
    for (const k of list) {
      if (k.platform === target.platform && k.kind === target.kind) {
        k.active = k.id === id;
      }
    }
    await writeAllPlatformKeys(list);
    if (target.platform === 'youtube') await syncActiveYoutubeFiles(list);
    return getCredentialsStatus();
  }

  async function deletePlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const target = list.find(k => k.id === id);
    const next = list.filter(k => k.id !== id);
    if (target?.active) {
      const replacement = next.find(k => k.platform === target.platform && k.kind === target.kind);
      if (replacement) replacement.active = true;
    }
    await writeAllPlatformKeys(next);
    if (!target || target.platform === 'youtube') await syncActiveYoutubeFiles(next);
    return getCredentialsStatus();
  }

  async function revealPlatformKey(keyId) {
    const id = String(keyId || '').trim();
    const list = await readAllPlatformKeys();
    const found = list.find(k => k.id === id);
    if (!found) throw Object.assign(new Error('未找到对应的平台 Key'), { status: 404 });
    return { id, value: found.value || '' };
  }

  async function hasChannelToken(channelId, platform = 'youtube') {
    if (await exists(path.join(tokensDir, platform, `${channelId}.json`))) return true;
    return exists(path.join(tokensDir, `${channelId}.json`));
  }

  async function updatePlatformKeys(update) {
    const list = await readAllPlatformKeys();
    if (!update(list)) return;
    await writeAllPlatformKeys(list);
    await syncActiveYoutubeFiles(list);
  }

  return {
    getCredentialsStatus: queued(getCredentialsStatus),
    saveCredentials: queued(saveCredentials),
    savePlatformKey: queued(savePlatformKey),
    activatePlatformKey: queued(activatePlatformKey),
    deletePlatformKey: queued(deletePlatformKey),
    revealPlatformKey: queued(revealPlatformKey),
    exportYoutubeCredentials: queued(exportYoutubeCredentials),
    readAllPlatformKeys: queued(readAllPlatformKeys),
    updatePlatformKeys: queued(updatePlatformKeys),
    hasChannelToken, readChannelToken, writeChannelToken,
  };
}
