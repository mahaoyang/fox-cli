import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  clearCompshareConfig,
  getBuiltinCompshareCliTool,
  getCompshareConfig,
  importCompshareConfig,
  saveCompshareConfig,
} from './compshare-cli.mjs';
import {
  clearXiangongyunConfig,
  getBuiltinXiangongyunTool,
  getXiangongyunConfig,
  importXiangongyunConfig,
  saveXiangongyunConfig,
} from './xiangongyun.mjs';
import { getBuiltinLocalEnvTool } from './local-env.mjs';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';
const BUILTIN_CHANNEL_BRIDGE_ID = 'builtin:channel-bridge';
const BUILTIN_MEDIA_POSTPROCESS_ID = 'builtin:media-postprocess';

const DEFAULT_TOOL_DIRS = [
  '/home/ha/workspace/video-studio',
  '/home/ha/workspace/assets-downloader',
  '/home/ha/workspace/demo-recorder',
];

const FRIENDLY_TOOL_NAMES = {
  'video-studio': '视频制作',
  'assets-downloader': '素材下载',
  'demo-recorder': '录屏演示',
  'media-postprocess': '媒体后处理',
  'channel-bridge': '频道管理',
  'compshare-cli': '优云智算',
  'xiangongyun': '仙宫云',
  'local-env': '本机环境',
};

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

## 3. 分层资产库与自动发现目录规范（通用）

### 3.1 两层作用域与自动发现
- **资产根目录**（Fox CLI 会自动扫描目录树并展示，**自动忽略** \`node_modules\`、\`.git\`、\`__pycache__\`、\`.venv\` 及 \`.\` 开头隐藏项）：
  - **全局共享层**：\`${homeDir}/data/assets/shared/\`（多频道共用资产）
  - **频道专属层**：\`${homeDir}/data/assets/channels/<channel_id>/\`（仅该频道生效；同名约定或同槽位时，频道层优先覆盖共享层）
- **推荐规范骨架（软约定，按需存在，不强制全建）**：
  - \`docs/\`：频道定位、制作规范、经验心得、流程说明、版权/选题禁忌
  - \`character/\`：角色/IP/人设、立绘、模型包、固定底片与背景
  - \`bgm/\`、\`sfx/\`：背景音乐与音效
  - \`branding/\`：Logo、片头/片尾、水印、字体、封面/版式模板
  - \`scripts/\`：跨期复用的自动化脚本与工具配置
- **自由扩展与自描述**：Agent 可根据任意频道的内容形态**自由增减、重组子目录**，无需修改桥接器代码，Fox CLI 会自动发现并渲染；建议在非显而易见的目录内放置 \`README.md\` 说明用途、调用方式与注意事项，便于后续 Agent 零成本接手。

### 3.2 通用归档与协作原则
1. **区分「跨期复用资产」与「单期/环境噪声」**：
   - **应归档**：跨期复用的文档规范、音视频/视觉/品牌资产、可复用模板与脚本工程。
   - **不应归档**：单期成品/工程/临时素材、可重建依赖与构建产物（如依赖目录、缓存）、以及包含密钥/凭据/敏感配置的文件。
   - **版权与合规**：源项目中标注了版权限制或仅作参考的素材，不要混入可直接商用目录；如需保留，放入独立参考目录并保留明确警示。
2. **保持复合工程完整性**：
   - 存在相对路径依赖的复合目录（如带配置、字体、资源与脚本的模板工程或模型包）应**整目录保留**（仅剔除可重建依赖），不要拆散导致引用失效。
3. **目录托管与结构化索引配合**：
   - 直接放入 \`shared/\` 或 \`channels/<channel_id>/\` 的文件与目录即可被 Fox CLI 自动发现与预览；
   - 需要跨频道按 \`role_key\` 槽位覆盖（如 \`default_bgm\`、\`main_host\`）或需要结构化检索的关键素材，可同时用 \`asset add\` 登记元信息；
   - 创作前优先结合：扫描 \`channels/<channel_id>/\` + \`shared/\` 目录，以及 \`asset list --channel <id> --resolve-overrides\`。
   - 不要随意删除托管目录中已有的用户素材；通过 \`asset add --copy --auto-classify\` 导入且无法确定分类的条目会标记 \`needs_review\`，可用 \`asset update <asset_id> --category <cat>\` 归类。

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
    displayName: FRIENDLY_TOOL_NAMES['channel-bridge'],
    path: homeDir,
    description: binExists
      ? 'Fox 内置频道往期记忆库 & YouTube 上传/定时发布/数据回流工具'
      : 'Fox 内置频道工具（尚未初始化，请先打开「频道管理」完成初始化）',
    contractPath: fs.existsSync(contractPath) ? contractPath : '',
    exists: binExists,
    builtin: true,
  };
}

function buildMediaPostprocessContract(homeDir, binPath) {
  return `# media-postprocess (Fox CLI 内置运行时)

图像、音频、视频的元数据剥离、抗 AI 水印扰动与重编码导出工具（Protocol v1.0，由 Fox CLI 内置托管）。

## 1. 调用方式（必须严格遵守）

所有命令必须使用 Fox CLI 托管的虚拟环境，**不要**依赖系统 PATH：

- **可执行文件**：\`${binPath}\`
- **推荐统一加 \`--envelope\`**（或设置 \`MEDIA_POSTPROCESS_ENVELOPE=1\`）：stdout 仅输出结构化 JSON（\`{ ok, protocol, data | error }\`）。

## 2. 环境变量

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| \`MEDIA_POSTPROCESS_FFMPEG\` | \`ffmpeg\` 可执行文件路径覆盖 | \`ffmpeg\` |
| \`MEDIA_POSTPROCESS_FFPROBE\` | \`ffprobe\` 可执行文件路径覆盖 | \`ffprobe\` |
| \`MEDIA_POSTPROCESS_OUTPUT_DIR\` | 未指定 \`-o/--output\` 时的默认输出目录 | 输入文件所在目录 |
| \`MEDIA_POSTPROCESS_ENVELOPE\` | 设为 \`1\` 时默认启用统一 JSON 信封输出 | \`0\` |

## 3. 子命令速查

- **能力探测**：
  \`\`\`bash
  "${binPath}" --envelope manifest
  \`\`\`
- **媒体流信息探测**：
  \`\`\`bash
  "${binPath}" --envelope probe <input_file>
  \`\`\`
- **图像后处理**（去元数据 + 非对称裁剪 + 非等比缩放 + lenscorrection + 微噪声 + setsar=1 + JPEG 导出）：
  \`\`\`bash
  "${binPath}" --envelope image <input_image> [-o <output.jpg>]
  \`\`\`
- **音频后处理**（auto/speech/music 分流、rubberband 变速变调、声学/M/S 扰动、2-pass loudnorm、转 pcm_s24le WAV）：
  \`\`\`bash
  "${binPath}" --envelope audio <input_audio> [-o <output.wav>]
  \`\`\`
- **视频后处理**（时空扰动 + lenscorrection + 条件 hqdn3d + fps=24 + 预设滤镜 + H.264/AAC MP4 导出）：
  \`\`\`bash
  "${binPath}" --envelope video <input_video> [-o <output.mp4>]
  \`\`\`

## 4. 退出码约定

- \`0\` (\`OK\`)：成功
- \`2\` (\`INVALID_ARGS\`)：参数不合法或不支持的文件扩展名
- \`10\` (\`INPUT_NOT_FOUND\`)：输入文件不存在
- \`11\` (\`FFMPEG_MISSING\`)：缺少 \`ffmpeg\`、\`ffprobe\` 或 H.264 编码器
- \`12\` (\`FFMPEG_FAILED\`)：FFmpeg / FFprobe 执行失败
- \`1\` (\`INTERNAL_ERROR\`)：其他内部错误

> 提示：任意子命令均可执行 \`"${binPath}" <subcommand> --help\` 查看完整参数。
`;
}

function venvBinPath(venvDir, name) {
  return IS_WIN
    ? path.join(venvDir, 'Scripts', `${name}.exe`)
    : path.join(venvDir, 'bin', name);
}

async function findCommand(candidates) {
  for (const cmd of candidates) {
    try {
      await execFileAsync(cmd, ['--version'], { timeout: 5000 });
      return cmd;
    } catch {
      // try next
    }
  }
  return null;
}

function findBundledWheelSync(wheelDir) {
  if (!wheelDir || !fs.existsSync(wheelDir)) return null;
  try {
    const files = fs.readdirSync(wheelDir).filter(f => f.endsWith('.whl')).sort().reverse();
    if (!files.length) return null;
    const fullPath = path.join(wheelDir, files[0]);
    const st = fs.statSync(fullPath);
    return {
      name: files[0],
      fullPath,
      stamp: `${files[0]}:${st.size}:${Math.floor(st.mtimeMs)}`,
    };
  } catch {
    return null;
  }
}

function getBuiltinMediaPostprocessTool(DATA) {
  const homeDir = path.join(DATA, 'media-postprocess');
  const binPath = venvBinPath(path.join(homeDir, 'venv'), 'media-postprocess');
  const contractPath = path.join(homeDir, 'CONTRACT.md');
  const binExists = fs.existsSync(binPath);

  try {
    fs.mkdirSync(homeDir, { recursive: true });
    const content = buildMediaPostprocessContract(homeDir, binPath);
    if (!fs.existsSync(contractPath) || fs.readFileSync(contractPath, 'utf8') !== content) {
      fs.writeFileSync(contractPath, content, 'utf8');
    }
  } catch {
    // ignore write errors
  }

  return {
    id: BUILTIN_MEDIA_POSTPROCESS_ID,
    name: 'media-postprocess',
    displayName: FRIENDLY_TOOL_NAMES['media-postprocess'],
    path: homeDir,
    description: binExists
      ? 'Fox 内置媒体后处理工具（图像/音频/视频去元数据、扰动与重编码）'
      : 'Fox 内置媒体后处理工具（正在后台初始化…）',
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
  const baseName = dirPath ? path.basename(dirPath) : '';
  const name = entry.name || baseName || 'tool';
  const displayName = FRIENDLY_TOOL_NAMES[name.toLowerCase()] || FRIENDLY_TOOL_NAMES[baseName.toLowerCase()] || name;
  return {
    id: entry.id,
    name,
    displayName,
    path: dirPath,
    description,
    contractPath,
    exists,
  };
}

export function createToolsService({ ROOT = '', DATA }) {
  const storePath = path.join(DATA, 'tools.json');
  const mediaPostprocessHome = path.join(DATA, 'media-postprocess');
  const mediaPostprocessVenv = path.join(mediaPostprocessHome, 'venv');
  const mediaPostprocessWheelDir = ROOT ? path.join(ROOT, 'vendor', 'media-postprocess') : '';
  const mediaPostprocessStampPath = path.join(mediaPostprocessVenv, '.installed-wheel');
  let mediaPostprocessInstallPromise = null;

  const ensureMediaPostprocessInstalled = async () => {
    const wheel = findBundledWheelSync(mediaPostprocessWheelDir);
    if (!wheel) return null;
    const binPath = venvBinPath(mediaPostprocessVenv, 'media-postprocess');
    if (fs.existsSync(binPath)) {
      try {
        const currentStamp = fs.readFileSync(mediaPostprocessStampPath, 'utf8').trim();
        if (currentStamp === wheel.stamp) return binPath;
      } catch {
        // reinstall
      }
    }
    if (mediaPostprocessInstallPromise) return mediaPostprocessInstallPromise;
    mediaPostprocessInstallPromise = (async () => {
      fs.mkdirSync(mediaPostprocessHome, { recursive: true });
      const uvCmd = await findCommand(['uv']);
      const pyBin = venvBinPath(mediaPostprocessVenv, 'python');
      if (uvCmd) {
        if (!fs.existsSync(pyBin)) {
          await execFileAsync(uvCmd, ['venv', mediaPostprocessVenv], { timeout: 60000 });
        }
        await execFileAsync(
          uvCmd,
          ['pip', 'install', '--python', pyBin, '--no-deps', '--force-reinstall', wheel.fullPath],
          { timeout: 120000 }
        );
      } else {
        const pythonCmd = await findCommand(IS_WIN ? ['python', 'py'] : ['python3', 'python']);
        if (!pythonCmd) return null;
        if (!fs.existsSync(pyBin)) {
          await execFileAsync(pythonCmd, ['-m', 'venv', mediaPostprocessVenv], { timeout: 60000 });
        }
        await execFileAsync(
          pyBin,
          ['-m', 'pip', 'install', '--no-deps', '--force-reinstall', wheel.fullPath],
          { timeout: 120000 }
        );
      }
      fs.writeFileSync(mediaPostprocessStampPath, wheel.stamp, 'utf8');
      return binPath;
    })().catch(() => null).finally(() => {
      mediaPostprocessInstallPromise = null;
    });
    return mediaPostprocessInstallPromise;
  };

  if (mediaPostprocessWheelDir) {
    ensureMediaPostprocessInstalled();
  }

  const saveStore = ({ tools, defaultTools }) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const cleanDefaults = Array.isArray(defaultTools)
      ? [...new Set(defaultTools.map(id => String(id || '').trim()).filter(Boolean))]
      : [];
    fs.writeFileSync(storePath, JSON.stringify({ tools, defaultTools: cleanDefaults }, null, 2), 'utf8');
  };

  const loadStore = () => {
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
      if (seeded.length) saveStore({ tools: seeded, defaultTools: [] });
      return { tools: seeded, defaultTools: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      const tools = Array.isArray(parsed?.tools) ? parsed.tools : [];
      const defaultTools = Array.isArray(parsed?.defaultTools)
        ? [...new Set(parsed.defaultTools.map(id => String(id || '').trim()).filter(Boolean))]
        : [];
      return { tools, defaultTools };
    } catch {
      return { tools: [], defaultTools: [] };
    }
  };

  const list = () => {
    const mediaTool = getBuiltinMediaPostprocessTool(DATA);
    if (!mediaTool.exists && mediaPostprocessWheelDir) {
      ensureMediaPostprocessInstalled();
    }
    const compshareTool = getBuiltinCompshareCliTool({ ROOT, DATA });
    const xiangongyunTool = getBuiltinXiangongyunTool({ ROOT, DATA });
    const localEnvTool = getBuiltinLocalEnvTool({ ROOT });
    const store = loadStore();
    const defaultSet = new Set(store.defaultTools);
    return [localEnvTool, compshareTool, xiangongyunTool, mediaTool, ...store.tools.map(hydrateTool)]
      .map(tool => ({ ...tool, defaultEnabled: defaultSet.has(tool.id) }));
  };

  const getDefaultTools = () => {
    const all = list();
    const availableIds = new Set(all.filter(t => t.exists !== false).map(t => t.id));
    return loadStore().defaultTools.filter(id => availableIds.has(id));
  };

  const setDefaultTools = ({ id, enabled, toolIds } = {}) => {
    const store = loadStore();
    let nextDefaults;
    if (Array.isArray(toolIds)) {
      nextDefaults = [...new Set(toolIds.map(v => String(v || '').trim()).filter(Boolean))];
    } else {
      const targetId = String(id || '').trim();
      if (!targetId) throw new Error('缺少工具 ID');
      const set = new Set(store.defaultTools);
      if (enabled) set.add(targetId);
      else set.delete(targetId);
      nextDefaults = [...set];
    }
    saveStore({ tools: store.tools, defaultTools: nextDefaults });
    return {
      ok: true,
      defaultTools: getDefaultTools(),
      tools: list(),
    };
  };
  const getChannelBridge = () => getBuiltinChannelBridgeTool(DATA);

  const add = ({ path: inputPath, name, description } = {}) => {
    const rawPath = String(inputPath || '').trim();
    if (!rawPath) throw new Error('请输入工具目录路径');
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const store = loadStore();
    const items = store.tools;
    const existing = items.find(t => path.resolve(t.path) === resolved);
    if (existing) {
      if (name && String(name).trim()) existing.name = String(name).trim();
      if (description !== undefined) existing.description = String(description).trim();
      saveStore({ tools: items, defaultTools: store.defaultTools });
      return { tool: hydrateTool(existing), tools: list() };
    }
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || path.basename(resolved),
      path: resolved,
      description: String(description || '').trim(),
    };
    items.push(entry);
    saveStore({ tools: items, defaultTools: store.defaultTools });
    return { tool: hydrateTool(entry), tools: list() };
  };

  const remove = (id) => {
    if (String(id || '').startsWith('builtin:')) {
      throw new Error('内置工具不可删除');
    }
    const store = loadStore();
    const next = store.tools.filter(t => t.id !== id);
    if (next.length === store.tools.length) throw new Error('工具不存在');
    const nextDefaults = store.defaultTools.filter(toolId => toolId !== id);
    saveStore({ tools: next, defaultTools: nextDefaults });
    return { ok: true, tools: list() };
  };

  return {
    list,
    getDefaultTools,
    setDefaultTools,
    getChannelBridge,
    ensureMediaPostprocessInstalled,
    add,
    remove,
    getCompshareConfig,
    saveCompshareConfig,
    importCompshareConfig,
    clearCompshareConfig,
    getXiangongyunConfig,
    saveXiangongyunConfig,
    importXiangongyunConfig,
    clearXiangongyunConfig,
  };
}
