import fs from 'node:fs';
import path from 'node:path';

const toolId = 'local:github-radar';
const DEFAULT_BASE_URL = 'https://haoyangma.com/ops/radar-9f4c2e8a7b1d603e/';

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_BASE_URL;
  return s.endsWith('/') ? s : `${s}/`;
}

function parseKeyValueAuth(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (['url', 'base_url', 'baseurl', 'radar_url'].includes(key)) out.baseUrl = val;
    else if (['username', 'user', 'radar_user'].includes(key)) out.username = val;
    else if (['password', 'pass', 'radar_password'].includes(key)) out.password = val;
  }
  return out;
}

function readJsonFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

function resolveRadarAuth({ configPath, legacyAuthPath, env = process.env }) {
  const fileData = readJsonFile(configPath);
  const fileUser = String(fileData.username || '').trim();
  const filePass = String(fileData.password || '').trim();
  if (fileUser && filePass) {
    return {
      configured: true,
      source: 'file',
      baseUrl: normalizeBaseUrl(fileData.baseUrl || fileData.base_url),
      username: fileUser,
      password: filePass,
    };
  }

  const envUser = String(env.RADAR_USERNAME || '').trim();
  const envPass = String(env.RADAR_PASSWORD || '').trim();
  if (envUser && envPass) {
    return {
      configured: true,
      source: 'env',
      baseUrl: normalizeBaseUrl(env.RADAR_BASE_URL),
      username: envUser,
      password: envPass,
    };
  }

  if (legacyAuthPath && fs.existsSync(legacyAuthPath)) {
    try {
      const parsed = parseKeyValueAuth(fs.readFileSync(legacyAuthPath, 'utf8'));
      if (parsed.username && parsed.password) {
        return {
          configured: true,
          source: 'legacy',
          baseUrl: normalizeBaseUrl(parsed.baseUrl),
          username: parsed.username,
          password: parsed.password,
        };
      }
    } catch {
      // ignore unreadable legacy file
    }
  }

  return {
    configured: false,
    source: 'none',
    baseUrl: normalizeBaseUrl(fileData.baseUrl || fileData.base_url || env.RADAR_BASE_URL),
    username: '',
    password: '',
  };
}

const buildFetchScript = ({ configPath, legacyAuthPath }) => `#!/usr/bin/env node
import fs from 'node:fs';

const CONFIG_PATH = ${JSON.stringify(configPath)};
const LEGACY_AUTH_PATH = ${JSON.stringify(legacyAuthPath)};
const DEFAULT_BASE_URL = ${JSON.stringify(DEFAULT_BASE_URL)};

const DEFAULT_TARGETS = {
  github: 'github/report.md',
  youtube: 'youtube/report.md',
  huggingface: 'huggingface/report.md',
  leaderboards: 'leaderboards/report.md',
  signals: 'signals/report.md',
  news: 'news/report.md',
  media: 'media/index.html',
};

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_BASE_URL;
  return s.endsWith('/') ? s : s + '/';
}

function parseKv(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\\r?\\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\\s*[:=]\\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (['url', 'base_url', 'baseurl', 'radar_url'].includes(key)) out.baseUrl = val;
    else if (['username', 'user', 'radar_user'].includes(key)) out.username = val;
    else if (['password', 'pass', 'radar_password'].includes(key)) out.password = val;
  }
  return out;
}

function loadAuth() {
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (data?.username && data?.password) {
        return { baseUrl: normalizeBaseUrl(data.baseUrl || data.base_url), username: data.username, password: data.password };
      }
    } catch {}
  }
  if (process.env.RADAR_USERNAME && process.env.RADAR_PASSWORD) {
    return { baseUrl: normalizeBaseUrl(process.env.RADAR_BASE_URL), username: process.env.RADAR_USERNAME, password: process.env.RADAR_PASSWORD };
  }
  if (LEGACY_AUTH_PATH && fs.existsSync(LEGACY_AUTH_PATH)) {
    const parsed = parseKv(fs.readFileSync(LEGACY_AUTH_PATH, 'utf8'));
    if (parsed.username && parsed.password) {
      return { baseUrl: normalizeBaseUrl(parsed.baseUrl), username: parsed.username, password: parsed.password };
    }
  }
  throw new Error('未找到云端趋势雷达凭据，请先配置 ' + CONFIG_PATH + ' 或设置环境变量 RADAR_USERNAME / RADAR_PASSWORD');
}

const arg = (process.argv[2] || '').trim();
if (!arg || arg === 'list' || arg === '--help' || arg === '-h') {
  console.log('用法: node fetch.mjs <主题或相对路径>');
  console.log('主题快捷名:');
  for (const [topic, rel] of Object.entries(DEFAULT_TARGETS)) {
    console.log(\`  \${topic.padEnd(14)} -> \${rel}\`);
  }
  console.log('结构化 JSON: github/index.data.json, youtube/index.data.json');
  process.exit(0);
}

const relPath = (DEFAULT_TARGETS[arg] || arg).replace(/^\\/+/, '');
const { baseUrl, username, password } = loadAuth();
const url = new URL(relPath, baseUrl);
const authHeader = 'Basic ' + Buffer.from(\`\${username}:\${password}\`, 'utf8').toString('base64');

const res = await fetch(url, {
  headers: { Authorization: authHeader, Accept: '*/*' },
  signal: AbortSignal.timeout(30000),
});
if (!res.ok) {
  console.error(\`拉取失败: HTTP \${res.status} \${res.statusText} (\${relPath})\`);
  process.exit(1);
}
process.stdout.write(await res.text());
`;

const contract = ({ fetchScriptPath, directory }) => `# github-radar 趋势雷达（云端优先）

趋势雷达已云端部署并定时自动采集发布。默认**直接读取云端最新数据**，不要在本机运行爬虫脚本。

## 读取数据（默认，走云端 HTTPS）

使用内置读取脚本（自动读取本机凭据，无需也不要查看凭据文件）：

\`\`\`bash
node "${fetchScriptPath}" <主题或路径>
\`\`\`

| 主题 | 默认快捷命令（轻量摘要） | 结构化数据 / 页面 |
| --- | --- | --- |
| GitHub 仓库 | \`node "${fetchScriptPath}" github\` | \`github/index.data.json\` |
| YouTube | \`node "${fetchScriptPath}" youtube\` | \`youtube/index.data.json\` |
| Hugging Face | \`node "${fetchScriptPath}" huggingface\` | \`huggingface/index.html\` |
| 模型榜单 | \`node "${fetchScriptPath}" leaderboards\` | \`leaderboards/index.html\` |
| 上游信号 | \`node "${fetchScriptPath}" signals\` | \`signals/index.html\` |
| 全球事件 | \`node "${fetchScriptPath}" news\` | \`news/index.html\` |
| 科技媒体 | \`node "${fetchScriptPath}" media\` | \`media/index.html\` |

- 回答时注明数据的采集/更新时间。
- 需要细粒度筛选或统计时，可读取 \`github/index.data.json\` 或 \`youtube/index.data.json\`。

## 更新与维护边界

- **日常选题与调研只读云端数据**，不要在本机跑 \`radar.py\`（避免与云端数据分裂或重复消耗 YouTube/GitHub API 配额）。
- 云端每 30 分钟由 \`systemd timer\` 按 \`schedule.json\` 自动采集并发布。
- 仅在用户明确要求立刻强制刷新某主题、且本机具备云端 SSH 权限时，可在服务器执行 \`python3 /opt/github-radar/controller.py --force <topic>\`。
- 修改爬虫代码或 \`schedule.json\` 频次时，在本机仓库（\`${directory}\`）修改并推送到 \`main\`，由 GitHub Actions 自动同步发布。

不要打开或输出凭据文件（\`config.json\`、\`API-KEYS/\`、\`.env\`）。
`;

export function createGithubRadarComponent({ DATA, directory }) {
  const radarDir = path.join(DATA, 'github-radar');
  const contractPath = path.join(radarDir, 'CONTRACT.md');
  const fetchScriptPath = path.join(radarDir, 'fetch.mjs');
  const configPath = path.join(radarDir, 'config.json');
  const legacyAuthPath = directory ? path.join(directory, 'API-KEYS', 'radar-web-auth.txt') : '';

  const syncFile = (filePath, content, mode) => {
    if (!fs.existsSync(filePath) || fs.readFileSync(filePath, 'utf8') !== content) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
      if (mode && process.platform !== 'win32') {
        try { fs.chmodSync(filePath, mode); } catch { /* ignore */ }
      }
    }
  };

  syncFile(fetchScriptPath, buildFetchScript({ configPath, legacyAuthPath }), 0o755);
  syncFile(contractPath, contract({ fetchScriptPath, directory }));

  const readConfig = () => {
    const auth = resolveRadarAuth({ configPath, legacyAuthPath });
    return {
      configPath,
      baseUrl: auth.baseUrl,
      configured: auth.configured,
      source: auth.source,
      username: auth.username,
    };
  };

  const saveConfig = ({ baseUrl, username, password } = {}) => {
    const user = String(username || '').trim();
    const pass = String(password || '').trim();
    if (!user || !pass) throw new Error('请填写趋势雷达账号与密码');
    writeJsonFile(configPath, {
      baseUrl: normalizeBaseUrl(baseUrl),
      username: user,
      password: pass,
    });
    return readConfig();
  };

  const clearConfig = () => {
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    return readConfig();
  };

  const exportConfig = () => {
    const auth = resolveRadarAuth({ configPath, legacyAuthPath });
    if (!auth.configured) throw new Error('趋势雷达尚未配置');
    return { baseUrl: auth.baseUrl, username: auth.username, password: auth.password };
  };

  const importConfig = ({ text } = {}) => {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('请提供趋势雷达配置内容');
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return saveConfig({
          baseUrl: parsed.baseUrl ?? parsed.base_url ?? parsed.url,
          username: parsed.username ?? parsed.user,
          password: parsed.password ?? parsed.pass,
        });
      }
    } catch {
      // fall through to key-value format
    }
    const kv = parseKeyValueAuth(raw);
    return saveConfig(kv);
  };

  return {
    id: toolId,
    describe: () => {
      if (!fs.existsSync(contractPath)) return null;
      return {
        id: toolId,
        name: 'github-radar',
        displayName: '趋势雷达',
        path: radarDir,
        description: '云端趋势雷达：读取 7 大主题最新热点与报告',
        contractPath,
        exists: true,
        detected: true,
      };
    },
    settings: {
      key: 'github-radar-config',
      read: readConfig,
      save: saveConfig,
      clear: clearConfig,
      export: exportConfig,
      import: importConfig,
    },
  };
}
