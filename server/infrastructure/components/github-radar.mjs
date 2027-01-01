import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../persistence/json.mjs';
import {
  normalizeBaseUrl,
  normalizeServerIp,
  parseKeyValueAuth,
  resolveRadarAuth,
} from './github-radar-auth.mjs';

const toolId = 'local:github-radar';
const authModuleSource = fs.readFileSync(new URL('./github-radar-auth.mjs', import.meta.url), 'utf8');


const buildFetchScript = ({ configPath, legacyAuthPath }) => `#!/usr/bin/env node
import { DEFAULT_TARGETS, fetchRadar, readRadarResponse, resolveRadarAuth, resolveRadarTargetUrl } from './github-radar-auth.mjs';

const CONFIG_PATH = ${JSON.stringify(configPath)};
const LEGACY_AUTH_PATH = ${JSON.stringify(legacyAuthPath)};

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

const auth = resolveRadarAuth({ configPath: CONFIG_PATH, legacyAuthPath: LEGACY_AUTH_PATH });
if (!auth.configured) {
  throw new Error('缺少趋势雷达地址或凭据，请先配置 ' + CONFIG_PATH + ' 或设置环境变量 RADAR_BASE_URL / RADAR_USERNAME / RADAR_PASSWORD');
}

const { url, relPath } = resolveRadarTargetUrl(arg, auth.baseUrl);
const authHeader = 'Basic ' + Buffer.from(\`\${auth.username}:\${auth.password}\`, 'utf8').toString('base64');

try {
  const res = await fetchRadar(url, auth.serverIp, { Authorization: authHeader, Accept: '*/*' });
  process.stdout.write(await readRadarResponse(res, relPath));
} catch (error) {
  console.error('拉取失败: ' + error.message);
  process.exitCode = 1;
}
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

- 配置服务器 IP 后通过 HTTPS 直连，仍校验域名证书及账号密码。验证页不能说明密码失效。
- 回答时注明数据的采集/更新时间。
- 需要细粒度筛选或统计时，可读取 \`github/index.data.json\` 或 \`youtube/index.data.json\`。

## 抓竞对文案（手动，在本机运行）

用户要抓某频道或视频的字幕、拆解竞对脚本和文风时使用。这项不读云端，可在任意目录执行：

\`\`\`bash
python3 "${directory}/youtube/transcripts.py" <频道名、@handle 或链接> --list
python3 -u "${directory}/youtube/transcripts.py" <频道> --top 3 --latest 2
python3 -u "${directory}/youtube/transcripts.py" <视频链接>
\`\`\`

先用 \`--list\` 确认，再放后台抓取，不要并行开多个。没有字幕时自动转写。退出码 2 表示 YouTube 要求验证，过一阵再重跑。结果在 \`${directory}/youtube/transcripts/\`，只留本机。

分析前先读 \`${directory}/.agents/skills/competitor-transcripts/SKILL.md\`，按其中的步骤和交付格式做。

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
  const authScriptPath = path.join(radarDir, 'github-radar-auth.mjs');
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

  syncFile(authScriptPath, authModuleSource);
  syncFile(fetchScriptPath, buildFetchScript({ configPath, legacyAuthPath }), 0o755);
  syncFile(contractPath, contract({ fetchScriptPath, directory }));

  const readConfig = () => {
    const auth = resolveRadarAuth({ configPath, legacyAuthPath });
    return {
      configPath,
      baseUrl: auth.baseUrl, serverIp: auth.serverIp,
      configured: auth.configured,
      source: auth.source,
      username: auth.username,
    };
  };

  const saveConfig = ({ baseUrl, serverIp, username, password } = {}) => {
    const user = String(username || '').trim();
    const pass = String(password || '').trim();
    const address = normalizeBaseUrl(baseUrl, { strict: true });
    if (!address) throw new Error('请填写趋势雷达云端地址');
    if (!user || !pass) throw new Error('请填写趋势雷达账号与密码');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    writeJson(configPath, {
      baseUrl: address,
      serverIp: normalizeServerIp(serverIp, baseUrl),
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
    return { baseUrl: auth.baseUrl, serverIp: auth.serverIp, username: auth.username, password: auth.password };
  };

  const importConfig = ({ text } = {}) => {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('请提供趋势雷达配置内容');
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { return saveConfig(parseKeyValueAuth(raw)); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('趋势雷达配置格式无效');
    return saveConfig({
      baseUrl: parsed.baseUrl ?? parsed.base_url ?? parsed.url,
      serverIp: parsed.serverIp,
      username: parsed.username ?? parsed.user,
      password: parsed.password ?? parsed.pass,
    });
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
