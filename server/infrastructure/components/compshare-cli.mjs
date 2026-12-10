import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BUILTIN_COMPSHARE_CLI_ID = 'builtin:compshare-cli';
const DEFAULT_PROFILE = 'default';

export function getCompshareConfigPath(env = process.env) {
  const override = String(env.COMPSHARE_CONFIG_FILE || '').trim();
  if (override) {
    return override.startsWith('~') ? path.join(os.homedir(), override.slice(1)) : path.resolve(override);
  }
  const xdg = String(env.XDG_CONFIG_HOME || '').trim();
  const root = xdg || path.join(os.homedir(), '.config');
  return path.join(root, 'compshare', 'config.json');
}

export function compshareAgentEnv(base = process.env) {
  return { COMPSHARE_CONFIG_FILE: getCompshareConfigPath({ ...process.env, ...base }) };
}

function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function readConfigFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { current_profile: DEFAULT_PROFILE, profiles: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { current_profile: DEFAULT_PROFILE, profiles: {} };
    const profiles = parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {};
    return {
      current_profile: String(parsed.current_profile || DEFAULT_PROFILE).trim() || DEFAULT_PROFILE,
      profiles,
    };
  } catch {
    return { current_profile: DEFAULT_PROFILE, profiles: {} };
  }
}

function writeConfigFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

export function getCompshareConfig() {
  const filePath = getCompshareConfigPath();
  const data = readConfigFile(filePath);
  const currentProfile = data.current_profile || DEFAULT_PROFILE;
  const active = data.profiles?.[currentProfile] || null;
  const envPublic = String(process.env.COMPSHARE_PUBLIC_KEY || '').trim();
  const envPrivate = String(process.env.COMPSHARE_PRIVATE_KEY || '').trim();
  const fileConfigured = Boolean(active?.public_key && active?.private_key);
  const envConfigured = Boolean(envPublic && envPrivate);
  return {
    configPath: filePath,
    currentProfile,
    profiles: Object.keys(data.profiles || {}).sort(),
    configured: fileConfigured || envConfigured,
    source: fileConfigured ? 'file' : envConfigured ? 'env' : 'none',
    publicKeyMasked: fileConfigured ? maskSecret(active.public_key) : envConfigured ? maskSecret(envPublic) : '',
    privateKeyMasked: fileConfigured ? maskSecret(active.private_key) : envConfigured ? maskSecret(envPrivate) : '',
  };
}

export function exportCompshareConfig() {
  const filePath = getCompshareConfigPath();
  const data = readConfigFile(filePath);
  const currentProfile = data.current_profile || DEFAULT_PROFILE;
  const active = data.profiles?.[currentProfile] || null;
  if (active?.public_key && active?.private_key) {
    return {
      current_profile: currentProfile,
      profiles: data.profiles,
    };
  }
  const envPublic = String(process.env.COMPSHARE_PUBLIC_KEY || '').trim();
  const envPrivate = String(process.env.COMPSHARE_PRIVATE_KEY || '').trim();
  if (envPublic && envPrivate) {
    return {
      current_profile: DEFAULT_PROFILE,
      profiles: { [DEFAULT_PROFILE]: { public_key: envPublic, private_key: envPrivate } },
    };
  }
  throw new Error('优云智算尚未配置');
}

export function saveCompshareConfig({ profile, publicKey, privateKey } = {}) {
  const name = String(profile || DEFAULT_PROFILE).trim() || DEFAULT_PROFILE;
  const pub = String(publicKey || '').trim();
  const priv = String(privateKey || '').trim();
  if (!pub || !priv) {
    throw new Error('请填写完整的 AccessKey ID 和 AccessKey Secret');
  }
  const filePath = getCompshareConfigPath();
  const data = readConfigFile(filePath);
  data.profiles = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
  data.profiles[name] = { public_key: pub, private_key: priv };
  data.current_profile = name;
  writeConfigFile(filePath, data);
  return getCompshareConfig();
}

export function parseCompshareImportText(rawText, fallbackProfile = DEFAULT_PROFILE) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('请粘贴或选择包含 AccessKey 的内容');

  // 1. Try JSON
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      if (parsed.profiles && typeof parsed.profiles === 'object') {
        const targetName = String(parsed.current_profile || Object.keys(parsed.profiles)[0] || fallbackProfile).trim() || DEFAULT_PROFILE;
        const entry = parsed.profiles[targetName];
        if (entry?.public_key && entry?.private_key) {
          return {
            fullConfig: parsed,
            profile: targetName,
            publicKey: String(entry.public_key).trim(),
            privateKey: String(entry.private_key).trim(),
          };
        }
      }
      const pub = parsed.public_key ?? parsed.publicKey ?? parsed.PublicKey ?? parsed.COMPSHARE_PUBLIC_KEY ?? parsed.AccessKeyId ?? parsed.accessKeyId;
      const priv = parsed.private_key ?? parsed.privateKey ?? parsed.PrivateKey ?? parsed.COMPSHARE_PRIVATE_KEY ?? parsed.AccessKeySecret ?? parsed.accessKeySecret;
      if (pub && priv) {
        return {
          profile: String(parsed.profile || fallbackProfile).trim() || DEFAULT_PROFILE,
          publicKey: String(pub).trim(),
          privateKey: String(priv).trim(),
        };
      }
    }
  } catch {
    // not JSON, continue to key-value parsing
  }

  // 2. Try key=value / export / Key: Value lines
  let pub = '';
  let priv = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/i, '');
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (['compshare_public_key', 'public_key', 'publickey', 'accesskeyid', 'access_key_id'].includes(key)) {
      pub = val;
    } else if (['compshare_private_key', 'private_key', 'privatekey', 'accesskeysecret', 'access_key_secret'].includes(key)) {
      priv = val;
    }
  }
  if (pub && priv) {
    return {
      profile: String(fallbackProfile || DEFAULT_PROFILE).trim() || DEFAULT_PROFILE,
      publicKey: pub,
      privateKey: priv,
    };
  }
  throw new Error('未能识别 AccessKey，请提供包含 AccessKey ID / Secret（或 public_key / private_key）的 JSON 或文本');
}

export function importCompshareConfig({ text, profile } = {}) {
  const parsed = parseCompshareImportText(text, profile);
  const filePath = getCompshareConfigPath();
  if (parsed.fullConfig) {
    const data = readConfigFile(filePath);
    data.profiles = { ...(data.profiles || {}), ...(parsed.fullConfig.profiles || {}) };
    data.current_profile = parsed.profile;
    writeConfigFile(filePath, data);
    return getCompshareConfig();
  }
  return saveCompshareConfig({
    profile: parsed.profile,
    publicKey: parsed.publicKey,
    privateKey: parsed.privateKey,
  });
}

export function clearCompshareConfig({ profile } = {}) {
  const filePath = getCompshareConfigPath();
  if (!fs.existsSync(filePath)) return getCompshareConfig();
  const data = readConfigFile(filePath);
  const target = String(profile || data.current_profile || DEFAULT_PROFILE).trim() || DEFAULT_PROFILE;
  if (data.profiles && Object.prototype.hasOwnProperty.call(data.profiles, target)) {
    delete data.profiles[target];
  }
  const remaining = Object.keys(data.profiles || {});
  data.current_profile = remaining[0] || DEFAULT_PROFILE;
  writeConfigFile(filePath, data);
  return getCompshareConfig();
}

function publishSkill({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'compshare-cli');
  const skillPath = path.join(homeDir, 'SKILL.md');
  const bundledPath = ROOT ? path.join(ROOT, 'vendor', 'compshare-cli', 'SKILL.md') : '';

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

export function getBuiltinCompshareCliTool({ ROOT = '', DATA }) {
  const homeDir = path.join(DATA, 'compshare-cli');
  const skillPath = path.join(homeDir, 'SKILL.md');
  const bundledPath = ROOT ? path.join(ROOT, 'vendor', 'compshare-cli', 'SKILL.md') : '';

  const effectiveSkillPath = fs.existsSync(skillPath) ? skillPath : (bundledPath && fs.existsSync(bundledPath) ? bundledPath : '');
  return {
    id: BUILTIN_COMPSHARE_CLI_ID,
    name: 'compshare-cli',
    displayName: '优云智算',
    path: fs.existsSync(homeDir) ? homeDir : path.dirname(effectiveSkillPath || homeDir),
    description: '管理优云智算 GPU 算力资源与 MiniMax H3 媒体任务（实例、镜像、SSH、计费）',
    contractPath: effectiveSkillPath,
    exists: Boolean(effectiveSkillPath),
    builtin: true,
  };
}

export function createCompshareComponent(paths) {
  publishSkill(paths);
  return {
    id: BUILTIN_COMPSHARE_CLI_ID,
    describe: () => getBuiltinCompshareCliTool(paths),
    settings: {
      key: 'compshare-config',
      read: getCompshareConfig,
      save: saveCompshareConfig,
      import: importCompshareConfig,
      export: exportCompshareConfig,
      clear: clearCompshareConfig,
    },
  };
}
