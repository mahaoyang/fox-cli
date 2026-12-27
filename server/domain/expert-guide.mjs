import { tagActions } from './session-tags.mjs';
import { expertLimits } from '../../shared/contracts/expert.js';

// The turn prompt, native tool and command bridge share one discoverable guide.
// Keep topic keys stable so a client can follow links without parsing prose.
const topics = {
  directory: {
    label: '专家、能力和历史',
    actions: ['list', 'describe', 'history'],
    usage: 'list 查全部，id 即 expertId，重名按编号区分。available 表示可用。describe(expertId) 查完整说明、工作目录和 recentJobs。self 代表管家，可查资料和设置，不能给自己派单。history(expertId,cursor?) 从最新页向前翻，传 nextCursor 直到 null。查询无需派单。cli 是实际客户端，model、effort 是模型和思考强度。steer 指主 Bot 插话支持，userSteer 仅指用户。未连接时先不插话，连接后重查。compact、context、image、audio、background 是原会话的压缩、上下文查询、图片、音频和后台执行方式。',
    example: { action: 'describe', expertId: 'self' }, next: ['dispatch', 'edit', 'tags', 'settings'],
  },
  dispatch: {
    label: '派单、插话和结果',
    actions: ['start', 'queue', 'steer', 'status', 'wait'],
    usage: '先查 tasks 或 list。canDispatch 表示能立即派发。canStart 用 start 开新一轮，canQueue 用 queue 等当前工作和用户队列结束后逐项新开一轮，均传 expertId、text，返回 jobId。可并行派给不同专家。canSteer 才可用 steer，另传 jobId=steerJobId。queueOnly 的轻量模型如 Luna、Haiku 忙时只排队。插话失败不自动排队，未确认勿重复发送。独立插话 accepted 只表示接收，用 tasks 和 history 跟进。用 status(jobId) 或 wait(jobId) 取委派结果，未结束时继续 wait，暂停时停止轮询。正常答完后任务由主会话继续持有，中止或出错会撤销本轮委派。跨轮从 tasks 查在办编号，从 describe.recentJobs 查近期结果。',
    example: { action: 'start', expertId: '编号', text: '核对字幕' }, next: ['tasks', 'queues'],
  },
  tasks: {
    label: '进度和停止',
    actions: ['tasks', 'cancel'],
    usage: 'tasks(expertId?) 查前台、后台和队列。按 canCancel 判断。委派和排队委派用 cancel(jobId)。独立回复用 cancel(expertId,jobId=taskId)，压缩不支持停止。stopping 表示停止中，本轮用 status(expertId,jobId) 核实，cancelled 表示已停止。后台任务用 set(expertId,field="stopBackground",text=taskId)，随后用 tasks 或 settings 核对。任务变化时重新查询。',
    example: { action: 'cancel', expertId: '编号', jobId: '当前独立回复的 taskId' }, next: ['queues', 'dispatch', 'settings'],
  },
  queues: {
    label: '暂停、恢复和清空',
    actions: ['pauseQueue', 'resumeQueue', 'clearQueue'],
    usage: '先查 tasks(expertId)。queuePaused 时不能追加或自动恢复，勿推断暂停人。pauseQueue 暂停，resumeQueue 恢复，clearQueue 只移除用户和主 Bot 的待发项，保留草稿、已预留项、在办任务和暂停状态。都传 expertId。队列变化时用 tasks 重查。',
    example: { action: 'pauseQueue', expertId: '编号' }, next: ['tasks', 'dispatch'],
  },
  edit: {
    label: '批量修改名称和说明',
    actions: ['edit'], fields: ['title', 'description'],
    usage: `按对话意图修改自己或专家的资料，无需用户逐个点名或重发。单项传 expertId、field、text，批量传 edits 数组。title 为 1–${expertLimits.title} 字符单行名称，description 为最多 ${expertLimits.description} 字符的说明。text 传完整新值，空串清空说明。同一编号可改两个字段，按顺序逐项保存，按 results 核对成败。长文分批，超时先核对已写入项。冲突时 describe 重读，只处理剩余项。`,
    example: { action: 'edit', edits: [{ expertId: '编号', field: 'description', text: '负责剪辑' }, { expertId: '编号', field: 'title', text: '后期' }] },
    next: ['directory'],
  },
  tags: {
    label: '会话标签和分类管理', actions: tagActions,
    usage: 'tags 查全局标签 id、name、count（含归档）和 revision。list、describe 查会话标签名。tagCreate(text=名称，1–32 字符) 可同时打标。tagAdd、tagRemove 传 tagId。打标目标用 expertId 或 expertIds 数组，可含 self，一次改一个标签，保留其他标签。全局操作传最新 revision 和 tagId，tagRename 用 text 改名，tagMerge 将其合入 targetId 并去重，tagDelete 从所有会话移除该标签。冲突后用 tags 重查。改标签不会改会话名称。',
    example: { action: 'tagCreate', text: '工程', expertIds: ['self', '编号'] }, next: ['directory', 'edit'],
  },
  settings: {
    label: '账号、额度、模型、思考、速度、压缩和后台任务',
    actions: ['settings', 'set'], fields: ['model', 'effort', 'speed', 'account', 'usage', 'autoCompact', 'threshold', 'compact', 'stopBackground'],
    usage: 'settings(expertId) 查自己或专家的当前值、上下文、后台任务、可改 fields 和 options。加 field=usage 查额度，account 查跨切目标。set(expertId,field,text) 的 text 是字符串。model、effort、speed 传选项 value，pending 表示待生效。autoCompact 用 true/false，threshold 为整个 CLI 共享的 1–100，compact 用 now。account 传目标账号 ID，仅空闲专家可跨切，后续用返回的新编号。后台停止用 stopBackground，详见 help(tasks)。影响费用、其他会话或跨账号时核对用户意图。不能重置默认。',
    example: { action: 'settings', expertId: 'self' }, next: ['tasks', 'video'],
  },
  video: {
    label: '工具、频道和默认播放列表',
    actions: ['settings', 'set'], fields: ['tools', 'toolOn', 'toolOff', 'channel', 'playlists'],
    usage: 'settings(expertId) 查 selectedTools 和 contexts["channel-bridge"] 的当前频道和默认列表。加 field=tools 查工具目录，支持时 channel 和 playlists 查可选项。set 用 toolOn/toolOff 加工具 ID 挂载或卸载。channel 传频道 ID，playlists 传逗号分隔的列表 ID，空串清除。先设频道再选列表，关联频道会联动工具。只修改会话关联。',
    example: { action: 'settings', expertId: '编号', field: 'channel' }, next: ['settings'],
  },
};

// The native schema is fixed when the thread starts. Help follows the live
// component registry and the user's current video preference.
export const expertActions = [...new Set(['help', ...Object.values(topics).flatMap(t => t.actions)])];
export const expertFields = Object.values(topics).flatMap(t => t.fields || []);
export const expertEditFields = topics.edit.fields;

function visibleTopics(fields = []) {
  const { video, ...base } = topics;
  if (!fields.includes('toolOn')) return base;
  if (fields.includes('channel')) return topics;
  return { ...base, video: {
    ...video, label: '会话工具', fields: ['tools', 'toolOn', 'toolOff'],
    usage: 'settings(expertId) 查 selectedTools，加 field=tools 查工具目录。set 用 toolOn/toolOff 加工具 ID 挂载或卸载。',
    example: { action: 'settings', expertId: '编号', field: 'tools' },
  } };
}

export function expertHelp(topic, fields) {
  const visible = visibleTopics(fields);
  const entries = Object.entries(visible);
  const found = entries.find(([key, value]) => key === topic || value.actions.includes(topic) || value.fields?.includes(topic));
  if (!found) return { topics: Object.fromEntries(entries.map(([key, { label, actions }]) => [key, { label, actions }])),
    usage: '用 help(topic) 查细节，也可传操作名或字段名。', example: { action: 'help', topic: 'edit' } };
  const [key, { next, ...details }] = found;
  return { topic: key, ...details, next: next.filter(name => Object.hasOwn(visible, name)) };
}

export function expertIndex(fields) {
  return '以本轮工具为准，旧版逐条点名和固定授权句式已取消。按对话意图操作，勿擅改无关内容。list 查全部，describe 读完整说明，history 翻聊天，tasks 查进度。以最新能力为准，委派只传文本。canStart 才 start，canQueue 才 queue，canSteer 才 steer，canCancel 才停止。需汇总时 wait 等结果。\n' +
    'help 查目录，传 topic 查用法和后续入口。' +
    Object.entries(visibleTopics(fields)).map(([key, value]) => key + ' ' + value.label).join('，') + '。\n';
}
