import { createHash } from 'node:crypto';
import { normalizeChannelMount, CHANNEL_TOOLS, MAX_CHANNEL_PLAYLISTS } from '../../../../shared/contracts/channel-mount.js';
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../persistence/atomic-file.mjs';
import { ensureHostEntry } from './entry.mjs';

const IS_WIN = process.platform === 'win32';

function buildChannelBridgeContract(entry, documentIndex) {
  return `# 频道工具

唯一入口：\`"${entry}" <子命令>\`。不确定参数时查对应的 \`--help\`。入口选择数据目录、在子进程内应用频道代理，并返回 \`{ ok, data, error }\`。勿改动或借用频道代理。

- 用 manifest --defaults [命令组 [操作]] 查看参数和覆盖选项。视频和播放列表查询返回 cache 来源，默认缓存 60 秒，实时查询加 --refresh。
- 查线上视频用 \`video list <channel_id> [--limit 50]\`（0 查全部）。查详情用 \`video get <channel_id> --video-id <id1,id2>\`（最多 50 个，missing_ids 表示未查到）。查字幕轨道用 \`video captions <channel_id> --video-id <id>\`。
- 用户指定优先，其次用当前挂载。频道不明确时查 \`channel list\`；发布前用 \`playlist list <channel_id> --max-results 0\` 核对列表归属。查实际成员用 \`playlist items <channel_id> <playlist_id>\`，按列表顺序返回全部视频、链接和发布时间。
- 字幕、标题、简介分别按用户本次要求处理。用户明确要求改线上翻译时，直接核对、修改并回读，无需用户配置频道。仅生成草稿时不上传。不得自行添加语言、补齐未指定的字段或顺带修改其他版本。
- 修改会自动核对线上状态。基于原文改写时，把查询结果的 edit_revision 传给 \`update --if-revision <值>\`。冲突后按最新内容重新合并，结果待核实时只查询。
- 立即公开或把已有视频改为私享前，说明频道、视频和目标可见性，明确确认后才传 \`--user-confirmed\`。核实上传状态且用户明确要求重传后才用 \`--reupload\`。视频与播放列表由用户本人删除。

## 按任务读取

${documentIndex}

频道业务数据按用户指定或当前频道 ID 调用对应命令获取。按需查阅对应页面，已知用法可直接查询。
`;
}

function channelDocuments(homeDir) {
  return [
    { file: 'episodes.md', topic: '往期记忆、查重、开期与返工重新登记', content: `# 往期记忆、查重与开期

多个窗口可做同一频道的不同期，各自只写单期目录，共享 GPU 也按单期隔离路径。

1. 开期用 \`memory start <channel_id> --title "<选题>" --workspace <单期目录>\`。撞题先确认，目录占用则换目录。仅查重用 \`memory check <channel_id> --title "<选题>"\`，按需看 archive_path、performance 和复盘。放弃用 \`memory drop <channel_id> --episode-id <id>\`。
2. 制作用 video-studio 在同一目录初始化。

用 \`memory list\`、\`memory add\`、\`memory sync\` 查看、补录或同步往期记忆。完整简介读 description，summary 可能是人工摘要。旧记录缺少简介时用 memory sync <channel_id> --backfill-descriptions 只补简介。

### 返工重新登记

新版已有 ID 时直接用 \`memory rebind <channel_id> --episode-id <原期号> --from-video-id <旧ID> --video-id <新ID>\` 预览。期号和旧 ID 查 \`memory list <channel_id>\`，已标删除的加 --status deleted。核对 before、after 和可选的 merge_episode_id 后，原命令加 --apply 写入，再用 memory list 回读。只更新本地登记，保留期号、工作区、归档和人工摘要。旧视频可已删除，后续同步跳过旧 ID。遇到冲突先核对归属，勿直接改库。
` },
    { file: 'publishing.md', topic: '播放列表、发布与归档', content: `# 播放列表、发布与归档

首次授权前在 Fox 中创建频道并配置代理。

发布把成片放在单期目录，用 \`video publish --manifest <manifest.json>\` 或 \`video upload\`，已有视频 ID 时只补做未完成步骤，上传结果待核实时先查线上。加入列表时，上传用 \`--playlists <id1>,<id2>\`，发布清单用 \`playlists\` 数组。

返工重传已绑定的单期时，--reupload 保留旧登记并暂缓归档，继续处理封面、播放列表和字幕。按回执 rebind 或已有新 ID 用 memory rebind 重新登记（见往期记忆），按需再用 memory archive 更新归档。仅追加副本时保留原绑定。

### 预演与默认值

上传先用 --dry-run 核对 payload.language_plan.decisions，更新先用 --preview 核对 language_plan.decisions 和 preserved。value 是实际值，source 是来源。按用户要求显式覆盖后再预览。上传默认私享、分类 28、通知订阅者、已开期自动归档。仅传 publish_at 会定时公开。清单可传 publish_mode、category_id、notify_subscribers、archive，直接上传可用 --publish-mode、--category-id、--no-notify、--no-archive。文案原语种默认继承频道，用 default_language 或 --default-lang 指定，传 null 或 --no-default-lang 可省略。音频语言独立指定。

### 字幕与翻译

- 先核对本期音频原语种和标题原语种。按原样使用语言代码，保留地区、字形差别。例如“繁体对齐简体”，先读取线上简体与繁体，只提交有差异的繁体字段，保留其他语言与字幕。省略简介会保留原值，只有明确要求清空译文简介时才提交空字符串。
- 制作中文字幕只运行 \`zh_subs.py <单期目录> --language zh-Hans\`，需要繁体时显式选择 \`--language zh-Hant\`。生成繁体文案另用 \`zh_metadata.py <单期目录> --field title --field description\`，按需选择字段。
- 发布清单用 language_selection 逐项列出 captions、title、description 的语言数组。只上传字幕可用 \`{"language_selection":{"captions":["zh-Hant"]}}\`，同时明确 default_audio_language。上传译文须显式给出 default_language。字幕轨道名默认语言代码，可用 --caption-name 语言=名称 和 --caption-draft 语言。已有视频补字幕用 \`--caption 语言=文件\`，文案翻译只用 \`--localizations 文件\`。只改定时不提交上述参数。
- 整期先用 \`video publish --manifest <文件> --dry-run\` 查 payload.language_plan；已有视频用 \`video update ... --preview\` 只读核对 language_plan。自行核对 actions 与本次要求一致且 blocked 为空，范围明确时直接执行。执行传 \`--if-language-plan <plan_id>\`，更新时另传 \`--if-revision <edit_revision>\`。变化后重新预览，不能擅自扩大范围。
- 结果不明只查询。用 \`video get <channel_id> --video-id <id> --refresh\` 核对 localizations 和 localization_changes，用 \`video captions <channel_id> --video-id <id> --refresh\` 核对轨道。发现计划外变更注明来源未确认，不自行删除、重传或改定时。

显式修改可见性会清除旧定时，先核对 decisions.publish_at 的 previous 和 value。仅改文案时不传 --privacy。撤下视频可在确认后用 \`video update <channel_id> --video-id <id> --privacy private --user-confirmed\`。

- 在 YouTube Studio 手动发布后归档工作区（需含 \`publish/meta.json\`，建议填好 \`entities\` / \`key_points\`）：\`memory archive <channel_id> --episode <单期目录> --video-id <id>\`。会自动归档文案、简介、封面、心得并挂到该期，不拷音视频
- 已有归档目录时用 \`memory link <channel_id> --video-id <id> --dir <归档目录>\` 挂接
- \`video {schedule,update}\`：定时发布或更新视频
  - 已发布的视频可直接修改，不要为此重新上传：\`video update <channel_id> --video-id <id>\` 支持 \`--title --description(-file) --tags --thumbnail --category-id --privacy --localizations <json> --caption 语言=文件 --playlists\`，只传要改的项
- \`jobs list\`：查看上传和定时任务。

用 \`playlist create\` 或 \`playlist update\` 新建或更新列表。新建默认私享，--privacy 可覆盖。
` },
    { file: 'assets.md', topic: '频道素材和共享素材', content: `# 频道素材和共享素材

- 用 \`asset list --channel <channel_id> --resolve-overrides\` 查生效素材，可用 \`--category\` 过滤。按返回的绝对路径和 notes 使用素材。
- Fox 自动发现 ${homeDir}/data/assets/ 下的 shared/ 和 channels/<channel_id>/，跳过隐藏目录及依赖目录（如 node_modules、__pycache__）。同名 role_key 的频道素材覆盖共享素材。
- 长期素材按作用域保存，按需建 docs、character、bgm、sfx、branding、scripts。用途不明时加 README.md。managed/ 留给桥接器导入。
- 需要按 role_key 覆盖或结构化检索时用 asset add。asset add --copy --auto-classify 产生的 needs_review 条目可用 asset update <asset_id> --category <cat> 归类。不要随意删已有用户素材。
- 跨期归档保留规范、模板和可复用素材；有相对引用的工程整目录保留。排除单期成品、工程、临时产物、可重建依赖和凭据。受限素材另存并标注版权。
` },
    { file: 'analytics.md', topic: '数据同步、诊断与复盘', content: `# 数据同步、诊断与复盘

后台曝光报表只复用已有任务。主动 sync-reach 可创建任务，传 --no-create 可禁止创建。analytics sync 默认含结束日在内 28 天，支持 --video-id 和 --max-age 0。诊断加 --no-write 可只返回结果。

诊断用 \`analytics report <channel_id> --video-id <id>\`，比较频道中位数、留存和流量来源，结果写入诊断.md。与用户讨论后将总结写入复盘.md，供开期与查重使用。

- \`analytics {sync,sync-reach,list}\`：回流与查看视频表现数据（播放、完播、CTR 等）
  - 看数据直接读现成文件，不要自己拼：\`<频道素材目录>/analytics/汇总_每视频.csv\`（聚合，每视频一行）和 \`明细_曝光按日.csv\`（明细，每视频每天一行）；每次同步后自动重写
- \`analytics daily <channel_id> --video-id <id1>,<id2> [--days N | --start-date ... --end-date ...] [--traffic] [--csv]\`：只读查询单期或多期视频按天的播放、观看时长、互动和涨粉走势；\`--traffic\` 附带按天流量来源拆分，\`--csv\` 重写 \`明细_播放按日.csv\`（及 \`明细_流量来源按日.csv\`）
` },
  ];
}

function publishDocument(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
  writeAtomic(file, content);
}

export function publishChannelDocuments(DATA) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const entry = ensureHostEntry(DATA);
  const documents = channelDocuments(homeDir);
  const revision = createHash('sha256').update(JSON.stringify(documents)).digest('hex').slice(0, 16);
  const docsDir = path.join(homeDir, 'docs', revision);
  fs.mkdirSync(docsDir, { recursive: true });
  const index = documents.map(({ topic, file }) => '- ' + topic + ' · ' + path.join(docsDir, file)).join('\n');
  for (const { file, content } of documents) publishDocument(path.join(docsDir, file), content);
  publishDocument(path.join(homeDir, 'WORKFLOWS.md'), '# 频道文档目录\n\n' + index + '\n');
  publishDocument(path.join(homeDir, 'CONTRACT.md'), buildChannelBridgeContract(entry, index));
}

export function describeChannelBridge(DATA, { documentsReady = true } = {}) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const binPath = IS_WIN
    ? path.join(homeDir, 'venv', 'Scripts', 'channel-bridge.exe')
    : path.join(homeDir, 'venv', 'bin', 'channel-bridge');
  const contractPath = path.join(homeDir, 'CONTRACT.md');
  const hasContract = documentsReady && fs.existsSync(contractPath);
  const binExists = fs.existsSync(binPath);

  return {
    id: 'builtin:channel-bridge',
    name: 'channel-bridge',
    displayName: '频道管理',
    path: homeDir,
    description: !documentsReady ? '频道文档未就绪' : binExists
      ? 'Fox 内置频道往期记忆库 & YouTube 上传/定时发布/数据回流工具'
      : 'Fox 内置频道工具（尚未初始化，请先打开「频道管理」完成初始化）',
    contractPath: hasContract ? contractPath : '',
    exists: binExists && hasContract,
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

export function describeChannelMount(DATA, channel, previousSignature = '', options) {
  channel = normalizeChannelMount(channel);
  if (!channel) {
    return '[已取消频道挂载，旧频道和默认列表失效]';
  }
  const bridge = describeChannelBridge(DATA, options);
  if (!bridge.exists) return null;
  const label = channel.channelName === channel.channelId ? channel.channelId : `${channel.channelName} (${channel.channelId})`;
  const lines = [`[频道] ${label} · 用时读 ${bridge.contractPath || bridge.path}`];
  const { playlists } = channel;
  const defaults = playlists.map(({ title, id }) => title === id ? id : `${title} (${id})`).join('、');
  lines.push(`默认播放列表：${defaults || '无'}`);
  const previousId = lastChannelId(previousSignature);
  if (previousId && previousId !== channel.channelId) {
    lines.push(`- 已从 ${previousId} 切换。原频道选题、列表、素材和工作区停用。处理原频道须先确认。`);
  }
  return lines.join('\n');
}

// Project only public identifiers and labels. Never forward the channel
// service status, which also contains proxy and authorization information.
export function createChannelMountAdapter(DATA, options, service) {
  async function choices(field, current) {
    if (field === 'channel') {
      const { channels, installError } = await service.getStatus();
      if (installError) throw new Error('频道工具未就绪');
      return channels.filter(ch => !['archived', 'disconnected'].includes(ch.status))
        .map(ch => ({ id: ch.id || ch.channel_id, name: ch.name || ch.channel_id }));
    }
    if (!current) throw new Error('请先关联频道');
    const { playlists } = await service.listPlaylists(current.channelId);
    return playlists.map(pl => ({ id: pl.id, title: pl.title || pl.id }));
  }
  async function select(field, text, current, tools, selected) {
    if (field === 'channel') {
      if (text === current?.channelId) return current;
      const channel = text && (await choices(field)).find(ch => ch.id === text);
      if (text && !channel) throw new Error('请选择可用频道');
      if (!!channel !== !!current) for (const tool of tools) {
        if (!CHANNEL_TOOLS.includes(tool.id) && !CHANNEL_TOOLS.includes(tool.name)) continue;
        if (!channel) selected.delete(tool.id);
        else if (tool.exists !== false) selected.add(tool.id);
      }
      return channel ? { channelId: channel.id, channelName: channel.name, playlists: [] } : null;
    }
    if (!current) throw new Error('请先关联频道');
    const ids = new Set(text ? text.split(',').map(id => id.trim()) : []);
    const playlists = ids.size ? (await choices(field, current)).filter(pl => ids.has(pl.id)) : [];
    if (ids.size > MAX_CHANNEL_PLAYLISTS || playlists.length !== ids.size) throw new Error('播放列表无效或过多');
    return { ...current, playlists };
  }
  return {
    normalize: normalizeChannelMount,
    composer: { fields: ['channel', 'playlists'], choices, select },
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
    describe: (context, previous) => describeChannelMount(DATA, context, previous, options),
  };
}
