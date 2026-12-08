import fs from 'node:fs';
import path from 'node:path';
import { ensureHostEntry } from './entry.mjs';

const IS_WIN = process.platform === 'win32';

function buildChannelBridgeContract(homeDir, entry) {
  return `# channel-bridge (Fox CLI 内置运行时)

频道往期记忆库、YouTube 播放列表、分层 IP 素材库与视频上传 / 定时发布 / 数据回流工具（由 Fox CLI 内置托管，与本地开发仓库隔离）。

## 1. 调用方式

唯一入口（下文及示例中的命令都用它）：

\`\`\`bash
"${entry}" <子命令> ...
\`\`\`

频道代理只用于本工具与 YouTube 之间（同一频道保持固定出口 IP），与你自己的网络代理无关：入口只在子进程内套用它，你不要读取、设置或借用频道代理，也不用为频道改自己的环境变量。入口同时指定数据目录并返回 \`{ ok, data, error }\` JSON。不要调用虚拟环境里的 \`channel-bridge\` 或其他副本。

## 单期闭环（多个窗口可同时做同一频道的不同期）

由用户决定每一步是否进行，不要自行往下推进。

1. **开期**：\`"${entry}" memory start <channel_id> --title "<选题>" --workspace <单期目录>\`。返回查重结果和 \`in_progress\`（别的窗口正在做的题），撞题先问用户。目录被占用会报错，换目录名。然后用 video-studio 在同一目录初始化。放弃时 \`memory drop <channel_id> --episode-id <id>\`。
2. **制作**：只写自己的单期目录。用共享的远端 GPU 时按单期分子目录，不要共用固定路径。
3. **发布**：成片放在单期目录内，用 \`video publish\` / \`video upload\`，会自动回写视频 ID 并归档。删除视频或播放列表、立即公开、重复上传只能由用户本人在终端执行：把完整命令交给用户。用户在 YouTube Studio 手动发布时：\`memory archive <channel_id> --episode <单期目录> --video-id <id>\`。
4. **诊断**：发布几天后 \`analytics report <channel_id> --video-id <id>\`，得到与频道中位数的对比、留存、流量来源（写入归档的 \`诊断.md\`）。
5. **复盘**：和用户讨论后，把结论写进归档里的 \`复盘.md\`。之后的开期和查重会带出它。

## 2. 标准工作流（Agent 执行顺序）

1. **先确认频道 ID**：不要猜测 \`channel_id\`，先列出已关联频道：
   \`\`\`bash
   "${entry}" channel list
   \`\`\`
2. **创作前：查往期记忆 & 查分层 IP 素材**：
   - 检查新选题是否与往期重复（返回的 \`archive_path\` 是该期归档目录，需要承接时读里面的文案和心得）：
     \`\`\`bash
     "${entry}" memory check <channel_id> --title "<新选题>"
     \`\`\`
   - 获取该频道**最终生效的长期 IP 素材**（自动合并全局共享层 \`shared\` + 频道专属层 \`channel:<id>\`，同名 \`role_key\` 频道层覆盖共享层）：
     \`\`\`bash
     "${entry}" asset list --channel <channel_id> --resolve-overrides
     \`\`\`
   - 返回的每条素材都带有可直接使用的绝对 \`path\`、\`category\`（\`character\` / \`bgm\` / \`sfx\` / \`branding\` / \`template\` / \`other\`）、\`role_key\` 与 \`notes\`（如音量、使用规范）。
   - 如需按分类过滤：加 \`--category bgm\` 或 \`--category character\`。
3. **发布前：查播放列表**：
   - 不要猜测 \`playlist_id\`，先查该频道已有播放列表：
     \`\`\`bash
     "${entry}" playlist list <channel_id>
     \`\`\`
   - 如需新建播放列表：
     \`\`\`bash
     "${entry}" playlist create <channel_id> --title "<合集名>" --privacy public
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
   - \`managed/\` 保留给桥接器导入的副本，Agent 的长期素材写入下列共享或频道目录。
   - 直接放入 \`shared/\` 或 \`channels/<channel_id>/\` 的文件与目录即可被 Fox CLI 自动发现与预览；
   - 需要跨频道按 \`role_key\` 槽位覆盖（如 \`default_bgm\`、\`main_host\`）或需要结构化检索的关键素材，可同时用 \`asset add\` 登记元信息；
   - 创作前优先结合：扫描 \`channels/<channel_id>/\` + \`shared/\` 目录，以及 \`asset list --channel <id> --resolve-overrides\`。
   - 不要随意删除托管目录中已有的用户素材；通过 \`asset add --copy --auto-classify\` 导入且无法确定分类的条目会标记 \`needs_review\`，可用 \`asset update <asset_id> --category <cat>\` 归类。

## 4. 完整子命令速查

- \`manifest\`：查看组件能力清单与协议版本
- \`channel {list,add,delete}\`：查看/管理本地频道。首次授权前在 Fox 中创建频道并配置代理
- \`playlist {list,create,update,delete}\`：管理频道 YouTube 播放列表
- \`asset {list,add,update,delete}\`：管理分层 IP 素材库
- \`memory {start,drop,archive,list,add,sync,link,check}\`：查看/同步往期视频记忆，挂接归档目录，检查选题重合度
- 一期发布后归档单期工作区（需含 \`publish/meta.json\`，建议填好 \`entities\` / \`key_points\`）：\`memory archive <channel_id> --episode <单期目录> --video-id <id>\`。会自动归档文案、简介、封面、心得并挂到该期，不拷音视频
- 已有归档目录时用 \`memory link <channel_id> --video-id <id> --dir <归档目录>\` 挂接
- 查重结果里的 \`performance\` 是该期实际表现
- \`video {upload,publish,schedule,update,delete}\`：上传、按清单发布、定时发布、更新或删除视频
  - 已发布的视频可直接修改，不要为此重新上传：\`video update <channel_id> --video-id <id>\` 支持 \`--title --description(-file) --tags --thumbnail --category-id --privacy --localizations <json> --caption 语言=文件 --playlists\`，只传要改的项
- \`analytics {sync,sync-reach,report,list}\`：回流与查看视频表现数据（播放、完播、CTR 等）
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

const MAX_PLAYLISTS = 20;

// Sessions saved before multi-select carry a single playlistId / playlistTitle.
function playlistsOf(value) {
  const list = Array.isArray(value?.playlists) ? value.playlists : [{ id: value?.playlistId, title: value?.playlistTitle }];
  const text = field => typeof field === 'string' ? field.trim().slice(0, 256) : '';
  const byId = new Map();
  for (const item of list) {
    const id = text(item?.id);
    if (id) byId.set(id, { id, title: text(item.title) || id });
  }
  return [...byId.values()].slice(0, MAX_PLAYLISTS);
}

const playlistKey = context => playlistsOf(context).map(item => item.id).sort().join(',');

// "channel|playlists" while one is selected, "|channel" after it is cleared, so that
// clearing and then picking another channel still counts as a switch.
const lastChannelId = signature => signature.split('|').find(Boolean) || '';

export function describeChannelMount(DATA, channel, previousSignature = '') {
  if (!channel?.channelId) {
    return '[本会话已取消关联频道上下文（后续请勿再默认操作之前的频道或播放列表）]';
  }
  const bridge = describeChannelBridge(DATA);
  if (!bridge.exists) return null;
  const contract = bridge.contractPath ? `（先阅读契约：${bridge.contractPath}）` : '';
  const lines = [
    `- ${bridge.displayName} (${bridge.name}): ${bridge.path}${contract}`,
    `- 当前频道: ${channel.channelName || channel.channelId} (channel_id: ${channel.channelId})`,
  ];
  const playlists = playlistsOf(channel);
  const previousId = lastChannelId(previousSignature);
  if (playlists.length) {
    lines.push('- 本期建议投放的播放列表（缺省值，非强制）:');
    for (const item of playlists) lines.push(`  · ${item.title} (playlist_id: ${item.id})`);
    lines.push(`  用户在对话中指定了别的目标时，以对话为准；没提到时，上传用 --playlists ${playlists.map(item => item.id).join(',')}`);
  } else if (previousSignature.startsWith(`${channel.channelId}|`) && previousSignature !== `${channel.channelId}|`) {
    lines.push('- 本期没有预设播放列表，此前的缺省列表作废（用户在对话中指定的目标仍然有效）。');
  }
  if (previousId && previousId !== channel.channelId) {
    lines.push(`- 频道已从 channel_id ${previousId} 切换为 ${channel.channelId}。此前的选题、播放列表、素材和工作区不再沿用；需要处理原频道内容时先向用户确认。`);
  }
  return `[本会话关联频道上下文（已自动加载 channel-bridge）]\n${lines.join('\n')}`;
}

function normalizeChannelMount(value) {
  const text = key => typeof value?.[key] === 'string' ? value[key].trim().slice(0, 256) : '';
  const channelId = text('channelId');
  if (!channelId) return null;
  return {
    channelId,
    channelName: text('channelName') || channelId,
    playlists: playlistsOf(value),
  };
}

export function createChannelMountAdapter(DATA) {
  return {
    normalize: normalizeChannelMount,
    signature: (context, previous = '') => {
      if (context?.channelId) return `${context.channelId}|${playlistKey(context)}`;
      return previous ? `|${lastChannelId(previous)}` : '';
    },
    note: (context, previous) => {
      const key = context?.channelId || '';
      if (key === previous) return null;
      // Names can repeat or change; the id is what identifies the channel.
      const name = context?.channelName && context.channelName !== key ? `${context.channelName} · ` : '';
      return { key, text: key ? `频道 · ${name}${key}` : `已取消关联频道 · ${previous}` };
    },
    describe: (context, previous) => describeChannelMount(DATA, context, previous),
  };
}
