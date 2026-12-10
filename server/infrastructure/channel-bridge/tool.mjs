import { createHash } from 'node:crypto';
import { normalizeChannelMount } from '../../../shared/contracts/channel-mount.js';
import fs from 'node:fs';
import path from 'node:path';
import { ensureHostEntry } from './entry.mjs';

const IS_WIN = process.platform === 'win32';

function buildChannelBridgeContract(homeDir, entry) {
  return `# channel-bridge (Fox CLI 内置运行时)

频道往期记忆库、YouTube 播放列表、分层 IP 素材库与视频上传 / 定时发布 / 数据回流工具（由 Fox CLI 内置托管，与本地开发仓库隔离）。

## 调用方式

用此入口执行下文命令：

\`\`\`bash
"${entry}" <子命令> ...
\`\`\`

入口选择数据目录并仅在子进程内应用频道代理。保持同一频道的固定出口，不读取、改动或借用频道代理。返回 \`{ ok, data, error }\` JSON。不要调用虚拟环境里的 \`channel-bridge\` 或其他副本。

## 频道与播放列表

用户明确指定的目标优先，其次用本会话挂载的频道。目标缺失或有歧义时运行 \`channel list\` 核实，必要时向用户确认。切换或取消挂载后，旧频道和列表不再是默认目标。
发布前用 \`playlist list <channel_id>\` 核对列表归属。用户未指定列表时可用当前频道的挂载默认列表。需要新建时用 \`playlist create\`。上传用 \`--playlists <id1>,<id2>\`，发布清单用 playlists 数组。

## 单期流程

每一步由用户决定是否推进。多个窗口可做同一频道的不同期，各自只写单期目录，共享 GPU 也按单期隔离路径。

1. 开期用 \`memory start <channel_id> --title "<选题>" --workspace <单期目录>\`。撞题先确认，目录占用则换目录。仅查重用 \`memory check <channel_id> --title "<选题>"\`，按需看 archive_path、performance 和复盘。放弃用 \`memory drop <channel_id> --episode-id <id>\`。
2. 制作用 video-studio 在同一目录初始化。用 \`asset list --channel <channel_id> --resolve-overrides\` 查生效素材，可用 --category 过滤，按返回的绝对 path、category、role_key 和 notes 使用素材。
3. 发布把成片放在单期目录，用 \`video publish --manifest <manifest.json>\` 或 \`video upload\`，成功后回写视频 ID 并归档。核实已有上传状态后，仅在用户明确要求再传一份时使用 --reupload。
4. 诊断用 \`analytics report <channel_id> --video-id <id>\`，比较频道中位数、留存和流量来源，结果写入诊断.md。与用户讨论后将总结写入复盘.md，供开期与查重使用。

立即公开或把已有视频改为私享前，说明频道、视频和目标可见性，用户明确确认后才传 --user-confirmed。撤下视频可在确认后用 \`video update <channel_id> --video-id <id> --privacy private --user-confirmed\`。禁止替用户删除视频或播放列表。

## 分层资产库

- Fox 自动发现 ${homeDir}/data/assets/ 下的 shared/ 和 channels/<channel_id>/，跳过隐藏目录及依赖目录（如 node_modules、__pycache__）。同名 role_key 的频道素材覆盖共享素材。
- 长期素材按作用域保存，按需建 docs、character、bgm、sfx、branding、scripts。用途不明时加 README.md。managed/ 留给桥接器导入。
- 需要按 role_key 覆盖或结构化检索时用 asset add。asset add --copy --auto-classify 产生的 needs_review 条目可用 asset update <asset_id> --category <cat> 归类。不要随意删已有用户素材。
- 跨期归档保留规范、模板和可复用素材；有相对引用的工程整目录保留。排除单期成品、工程、临时产物、可重建依赖和凭据。受限素材另存并标注版权。

## 其他命令

- \`manifest\`：查看组件能力清单与协议版本
- \`channel {list,add}\`：查看/管理本地频道。首次授权前在 Fox 中创建频道并配置代理
- \`playlist update\`：更新频道播放列表
- \`asset {list,add,update,delete}\`：管理分层 IP 素材库
- \`memory {list,add,sync}\`：查看、补录或同步往期视频记忆
- 在 YouTube Studio 手动发布后归档工作区（需含 \`publish/meta.json\`，建议填好 \`entities\` / \`key_points\`）：\`memory archive <channel_id> --episode <单期目录> --video-id <id>\`。会自动归档文案、简介、封面、心得并挂到该期，不拷音视频
- 已有归档目录时用 \`memory link <channel_id> --video-id <id> --dir <归档目录>\` 挂接
- \`video {schedule,update}\`：定时发布或更新视频
  - 已发布的视频可直接修改，不要为此重新上传：\`video update <channel_id> --video-id <id>\` 支持 \`--title --description(-file) --tags --thumbnail --category-id --privacy --localizations <json> --caption 语言=文件 --playlists\`，只传要改的项
- \`analytics {sync,sync-reach,list}\`：回流与查看视频表现数据（播放、完播、CTR 等）
  - 看数据直接读现成文件，不要自己拼：\`<频道素材目录>/analytics/汇总_每视频.csv\`（聚合，每视频一行）和 \`明细_曝光按日.csv\`（明细，每视频每天一行）；每次同步后自动重写
- \`jobs list\`：查看上传/定时/删除任务记录

> 提示：任意子命令均可执行 \`"${entry}" <subcommand> --help\` 查看完整参数。
`;
}

export function describeChannelBridge(DATA) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const binPath = IS_WIN
    ? path.join(homeDir, 'venv', 'Scripts', 'channel-bridge.exe')
    : path.join(homeDir, 'venv', 'bin', 'channel-bridge');
  const contractPath = path.join(homeDir, 'CONTRACT.md');
  const binExists = fs.existsSync(binPath);

  try {
    fs.mkdirSync(homeDir, { recursive: true });
    const entry = ensureHostEntry(DATA);
    const content = buildChannelBridgeContract(homeDir, entry);
    if (!fs.existsSync(contractPath) || fs.readFileSync(contractPath, 'utf8') !== content) {
      fs.writeFileSync(contractPath, content, 'utf8');
    }
  } catch {
    // ignore write errors
  }

  return {
    id: 'builtin:channel-bridge',
    name: 'channel-bridge',
    displayName: '频道管理',
    path: homeDir,
    description: binExists
      ? 'Fox 内置频道往期记忆库 & YouTube 上传/定时发布/数据回流工具'
      : 'Fox 内置频道工具（尚未初始化，请先打开「频道管理」完成初始化）',
    contractPath: fs.existsSync(contractPath) ? contractPath : '',
    exists: binExists,
    builtin: true,
  };
}

function playlistKey(playlists) {
  const ids = playlists.map(item => item.id).sort();
  if (ids.length < 2) return ids[0] || '';
  return '#' + createHash('sha256').update(ids.join(',')).digest('hex');
}

// "channel|playlists" while one is selected, "|channel" after it is cleared, so that
// clearing and then picking another channel still counts as a switch.
const lastChannelId = signature => signature.split('|').find(Boolean) || '';

export function describeChannelMount(DATA, channel, previousSignature = '', { refresh = false } = {}) {
  channel = normalizeChannelMount(channel);
  if (!channel) {
    return '[已取消频道关联，请勿默认使用原频道或播放列表]';
  }
  const bridge = describeChannelBridge(DATA);
  if (!bridge.exists) return null;
  const lines = [`[频道挂载] ${channel.channelName ? `${channel.channelName} ` : ''}(${channel.channelId})`];
  lines.push(bridge.contractPath ? `使用前读 ${bridge.contractPath}` : `channel-bridge: ${bridge.path}`);
  const { playlists } = channel;
  if (refresh) {
    const defaults = playlists.map(({ title, id }) => `${title} (${id})`).join('、') || '无';
    lines.push(`默认播放列表：${defaults}。用户指定优先，使用默认列表前核对归属。`);
    return lines.join('\n');
  }
  const previousId = lastChannelId(previousSignature);
  if (playlists.length) {
    lines.push('- 默认播放列表（替换此前的默认选择）:');
    for (const item of playlists) lines.push(`  · ${item.title} (playlist_id: ${item.id})`);
    lines.push('  用户指定优先。使用默认列表前核对归属，上传用 --playlists（ID 以逗号分隔）。');
  } else if (previousSignature.startsWith(`${channel.channelId}|`) && previousSignature !== `${channel.channelId}|`) {
    lines.push('- 原默认列表作废，用户指定仍有效。');
  }
  if (previousId && previousId !== channel.channelId) {
    lines.push(`- 已从 ${previousId} 切换。原选题、列表、素材及工作区不再沿用，处理原频道内容须先确认。`);
  }
  return lines.join('\n');
}

export function createChannelMountAdapter(DATA) {
  return {
    normalize: normalizeChannelMount,
    signature: (context, previous = '') => {
      const channel = normalizeChannelMount(context);
      if (channel) return `${channel.channelId}|${playlistKey(channel.playlists)}`;
      return previous ? `|${lastChannelId(previous)}` : '';
    },
    note: (context, previous) => {
      const key = context?.channelId || '';
      if (key === previous) return null;
      // Names can repeat or change; the id is what identifies the channel.
      const name = context?.channelName && context.channelName !== key ? `${context.channelName} · ` : '';
      return { key, text: key ? `频道 · ${name}${key}` : `已取消关联频道 · ${previous}` };
    },
    describe: (context, previous, options) => describeChannelMount(DATA, context, previous, options),
  };
}
