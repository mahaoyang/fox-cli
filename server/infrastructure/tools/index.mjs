import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const IS_WIN = process.platform === 'win32';
const BUILTIN_CHANNEL_BRIDGE_ID = 'builtin:channel-bridge';

const DEFAULT_TOOL_DIRS = [
  '/home/ha/workspace/video-studio',
  '/home/ha/workspace/assets-downloader',
  '/home/ha/workspace/demo-recorder',
];

function buildChannelBridgeContract(homeDir, binPath) {
  return `# channel-bridge (Fox CLI 内置运行时)

频道往期记忆库与 YouTube 上传 / 定时发布 / 数据回流工具（由 Fox CLI 内置管理，与本地开发仓库隔离）。

## 调用方式（重要）

必须使用 Fox CLI 托管的虚拟环境与数据目录，不要调用其他路径的 \`channel-bridge\`：

- **可执行文件**：\`${binPath}\`
- **数据根目录（环境变量）**：\`CHANNEL_BRIDGE_HOME=${homeDir}\`

示例：
\`\`\`bash
CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope channel list
CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope memory list --channel <channel_id>
CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope memory check --channel <channel_id> --title "<新选题>"
\`\`\`

## 常用子命令

- \`manifest\`：查看组件能力清单与协议版本
- \`channel {list,add,connect,delete}\`：查看/管理已关联频道
- \`playlist {list,create,update,delete}\`：查看、新建、更新或删除频道 YouTube 播放列表
- \`asset {list,add,update,delete}\`：分层 IP 素材管理（全局共享 + 频道专属，支持 \`--channel\` 自动合并共享层与 \`--resolve-overrides\`）
- \`memory {list,add,sync,check}\`：查看/同步往期视频记忆，检查新选题重合度
- \`video {upload,publish,schedule,update,delete}\`：上传、按清单发布、定时发布、更新或删除视频
- \`analytics {sync,sync-reach,list}\`：回流与查看视频表现数据（播放、完播、CTR 等）
- \`jobs list\`：查看上传/定时/删除任务记录

> 提示：加上 \`--envelope\` 可获得统一 JSON 输出；具体参数可执行 \`<bin> <subcommand> --help\` 查看。
`;
}

function getBuiltinChannelBridgeTool(DATA) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const binPath = IS_WIN
    ? path.join(homeDir, 'venv', 'Scripts', 'channel-bridge.exe')
    : path.join(homeDir, 'venv', 'bin', 'channel-bridge');
  const contractPath = path.join(homeDir, 'CONTRACT.md');
  const binExists = fs.existsSync(binPath);

  try {
    fs.mkdirSync(homeDir, { recursive: true });
    const content = buildChannelBridgeContract(homeDir, binPath);
    if (!fs.existsSync(contractPath) || fs.readFileSync(contractPath, 'utf8') !== content) {
      fs.writeFileSync(contractPath, content, 'utf8');
    }
  } catch {
    // ignore write errors
  }

  return {
    id: BUILTIN_CHANNEL_BRIDGE_ID,
    name: 'channel-bridge',
    path: homeDir,
    description: binExists
      ? 'Fox 内置频道往期记忆库 & YouTube 上传/定时发布/数据回流工具'
      : 'Fox 内置频道工具（尚未初始化，请先打开「频道管理」完成初始化）',
    contractPath: fs.existsSync(contractPath) ? contractPath : '',
    exists: binExists,
    builtin: true,
  };
}

function findContractFile(dirPath) {
  for (const name of ['CONTRACT.md', 'SKILL.md', 'README.md']) {
    const full = path.join(dirPath, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return '';
}

function readSummary(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const text = fs.readFileSync(filePath, 'utf8').slice(0, 1500);
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      if (line.startsWith('---') || line.startsWith('```') || line.startsWith('>')) continue;
      const cleaned = line.replace(/[`*_]/g, '').trim();
      if (cleaned.length >= 6) return cleaned.slice(0, 100);
    }
    const heading = lines.find(l => l.startsWith('#'));
    return heading ? heading.replace(/^#+\s*/, '').trim().slice(0, 100) : '';
  } catch {
    return '';
  }
}

function hydrateTool(entry) {
  const dirPath = String(entry.path || '').trim();
  const exists = Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
  const contractPath = exists ? findContractFile(dirPath) : '';
  const description = entry.description || (contractPath ? readSummary(contractPath) : '');
  return {
    id: entry.id,
    name: entry.name || path.basename(dirPath) || 'tool',
    path: dirPath,
    description,
    contractPath,
    exists,
  };
}

export function createToolsService({ DATA }) {
  const storePath = path.join(DATA, 'tools.json');

  const saveRaw = (items) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify({ tools: items }, null, 2), 'utf8');
  };

  const loadRaw = () => {
    if (!fs.existsSync(storePath)) {
      const seeded = [];
      for (const dir of DEFAULT_TOOL_DIRS) {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          seeded.push({
            id: crypto.randomUUID(),
            name: path.basename(dir),
            path: dir,
            description: '',
          });
        }
      }
      if (seeded.length) saveRaw(seeded);
      return seeded;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return Array.isArray(parsed?.tools) ? parsed.tools : [];
    } catch {
      return [];
    }
  };

  const list = () => [getBuiltinChannelBridgeTool(DATA), ...loadRaw().map(hydrateTool)];

  const add = ({ path: inputPath, name, description } = {}) => {
    const rawPath = String(inputPath || '').trim();
    if (!rawPath) throw new Error('请输入工具目录路径');
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const items = loadRaw();
    const existing = items.find(t => path.resolve(t.path) === resolved);
    if (existing) {
      if (name && String(name).trim()) existing.name = String(name).trim();
      if (description !== undefined) existing.description = String(description).trim();
      saveRaw(items);
      return { tool: hydrateTool(existing), tools: list() };
    }
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || path.basename(resolved),
      path: resolved,
      description: String(description || '').trim(),
    };
    items.push(entry);
    saveRaw(items);
    return { tool: hydrateTool(entry), tools: list() };
  };

  const remove = (id) => {
    if (String(id || '').startsWith('builtin:')) {
      throw new Error('内置工具不可删除');
    }
    const items = loadRaw();
    const next = items.filter(t => t.id !== id);
    if (next.length === items.length) throw new Error('工具不存在');
    saveRaw(next);
    return { ok: true, tools: list() };
  };

  return { list, add, remove };
}
