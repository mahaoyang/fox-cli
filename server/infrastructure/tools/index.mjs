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

频道往期记忆库、YouTube 播放列表、分层 IP 素材库与视频上传 / 定时发布 / 数据回流工具（由 Fox CLI 内置托管，与本地开发仓库隔离）。

## 1. 调用方式（必须严格遵守）

所有命令必须使用 Fox CLI 托管的虚拟环境与数据目录，**不要**调用系统 PATH 或其他开发目录中的 \`channel-bridge\`：

- **可执行文件**：\`${binPath}\`
- **数据根目录（环境变量）**：\`CHANNEL_BRIDGE_HOME=${homeDir}\`
- **推荐统一加 \`--envelope\`**：返回结构化 JSON（\`{ ok, data, error }\`），便于解析。

为方便阅读，下文用 \`CB\` 代指：
\`\`\`bash
CB='CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope'
\`\`\`

## 2. 标准工作流（Agent 执行顺序）

1. **先确认频道 ID**：不要猜测 \`channel_id\`，先列出已关联频道：
   \`\`\`bash
   CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope channel list
   \`\`\`
2. **创作前：查往期记忆 & 查分层 IP 素材**：
   - 检查新选题是否与往期重复：
     \`\`\`bash
     CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope memory check --channel <channel_id> --title "<新选题>"
     \`\`\`
   - 获取该频道**最终生效的长期 IP 素材**（自动合并全局共享层 \`shared\` + 频道专属层 \`channel:<id>\`，同名 \`role_key\` 频道层覆盖共享层）：
     \`\`\`bash
     CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope asset list --channel <channel_id> --resolve-overrides
     \`\`\`
   - 返回的每条素材都带有可直接使用的绝对 \`path\`、\`category\`（\`character\` / \`bgm\` / \`sfx\` / \`branding\` / \`template\` / \`other\`）、\`role_key\` 与 \`notes\`（如音量、使用规范）。
   - 如需按分类过滤：加 \`--category bgm\` 或 \`--category character\`。
3. **发布前：查播放列表**：
   - 不要猜测 \`playlist_id\`，先查该频道已有播放列表：
     \`\`\`bash
     CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope playlist list <channel_id>
     \`\`\`
   - 如需新建播放列表：
     \`\`\`bash
     CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" --envelope playlist create <channel_id> --title "<合集名>" --privacy public
     \`\`\`
4. **上传 / 定时发布并加入播放列表**：
   - 使用 \`video upload\`（带 \`--playlists <playlist_id1>,<playlist_id2>\`）或 \`video publish --manifest <manifest.json>\`（manifest 中可写 \`playlists\` 数组）。
   - 执行具体上传前，先用 \`--help\` 核对参数。

## 3. 分层 IP 素材库规则（重要）

- **两层作用域**：
  - \`shared\`：全局共享层，多频道共用（例如通用音效、共享背景音乐、通用人物立绘）。
  - \`channel:<channel_id>\`：频道专属层，仅该频道生效。
- **继承与覆盖**：查询时带 \`--channel <id> --resolve-overrides\`，若频道层和共享层存在相同的 \`(category, role_key)\`（如都定义了 \`default_bgm\` 或 \`main_host\`），**频道层自动覆盖共享层**。
- **路径自动托管**：用户通过界面拖入的素材已由 \`channel-bridge\` 自动复制到 \`${homeDir}/assets/\` 托管；**直接读取 \`asset list\` 返回的 \`path\` 即可，不要手动移动或删除托管目录里的文件**。
- **自动归类与待确认**：通过 \`asset add --copy --auto-classify\` 导入时会自动按扩展名与文件名归类；无法确定时会打上 \`needs_review\` 标签，可在界面或用 \`asset update <asset_id> --category <cat>\` 归类（更新分类后自动移除 \`needs_review\`）。

## 4. 完整子命令速查

- \`manifest\`：查看组件能力清单与协议版本
- \`channel {list,add,connect,delete}\`：查看/管理已关联频道
- \`playlist {list,create,update,delete}\`：管理频道 YouTube 播放列表
- \`asset {list,add,update,delete}\`：管理分层 IP 素材库
- \`memory {list,add,sync,check}\`：查看/同步往期视频记忆，检查选题重合度
- \`video {upload,publish,schedule,update,delete}\`：上传、按清单发布、定时发布、更新或删除视频
- \`analytics {sync,sync-reach,list}\`：回流与查看视频表现数据（播放、完播、CTR 等）
- \`jobs list\`：查看上传/定时/删除任务记录

> 提示：任意子命令均可执行 \`CHANNEL_BRIDGE_HOME="${homeDir}" "${binPath}" <subcommand> --help\` 查看完整参数。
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

  const list = () => loadRaw().map(hydrateTool);
  const getChannelBridge = () => getBuiltinChannelBridgeTool(DATA);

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

  return { list, getChannelBridge, add, remove };
}
