import { expertIdOf } from './expert-directory.mjs';

const self = Symbol('current manager');

// Match a whole user request. Never scan quotes, transcript messages or tool results for permission.
function literal(raw) {
  const value = raw.trim();
  const pairs = { '「': '」', '“': '”', '"': '"', '『': '』' };
  const end = pairs[value[0]];
  if (end) {
    const text = value.replace(/[。！!]$/, '');
    if (text.endsWith(end) && text.indexOf(end, 1) === text.length - 1) return text.slice(1, -1);
  } else if (!/[\r\n？?]|(?:吗|么|呢|行不行|好不好)[。！!]*$/.test(value)) {
    return value.replace(/[。！!]$/, '');
  }
}

export function expertEditRequest(message, directory) {
  if (!message) return;
  const line = message.trim().replace(/^(?:请|麻烦)?(?:帮我|替我)?[ \t]*/, '');
  const direct = line.match(/^(?:把|将)[ \t]*(\S[^\r\n]{0,511}?)[ \t]*(?:(?:的[ \t]*)?(会话说明|说明|会话名称|名称|名字)[ \t]*)?(改名为|改名成|改名叫|重命名为|改为|改成|设为|设置为|修改为|更新为)[ \t]*([\s\S]+)$/);
  const clear = line.match(/^清空[ \t]*(\S[^\r\n]{0,511}?)[ \t]*的(?:会话)?说明[。！!]?$/);
  const compose = line.match(/^(?:给|为)[ \t]*(\S[^\r\n]{0,511}?)[ \t]*(?:重新写|重写|改写|更新|修改|改|完善|设置|重新起|重新取|换)(?:一个|个|一份|一段)?(?:新)?(?:会话)?(说明|名称|名字)[。！!]?$/);
  const match = direct || clear || compose;
  if (!match) return;
  const target = /^(?:你|你自己|自己|主[ \t]*bot|本会话|当前会话)$/i.test(match[1].trim())
    ? self : literal(match[1].replace(/^(?:会话|专家)[ \t]*(?=[「“"『])/, ''));
  if (!target) return;
  let field, value;
  if (direct) {
    const rename = /名/.test(direct[3]);
    if (!direct[2] && !rename) return;
    field = direct[2]?.endsWith('说明') ? 'description' : 'title';
    if (field === 'description' && rename) return;
    value = literal(direct[4]);
    if (!value?.trim()) return;
    // Mixed instructions and quoted examples must not become a literal change.
    const quoted = /^[「“"『]/.test(direct[4]);
    if (!quoted && /[，。,；;！!]|先别|不要|暂不|是否|举例|假设|什么|怎么|如何|能否|会不会|可以吗/.test(value)) return;
  } else if (clear) {
    field = 'description';
    value = '';
  } else {
    field = compose[2] === '说明' ? 'description' : 'title';
  }
  const item = uniqueEditTarget(directory, target);
  if (!item) return;
  const { profile, worker } = item;
  return { worker, target, expertId: expertIdOf(profile, worker), title: worker.title,
    field, value, previous: worker[field] || '' };
}

export function uniqueEditTarget(directory, target) {
  const matches = Array.from(directory).filter(({ profile, worker }) =>
    target === self ? worker.mainBot : worker.title === target || (!worker.mainBot && expertIdOf(profile, worker) === target));
  return matches.length === 1 ? matches[0] : undefined;
}

// Only an imperative naming one session can refer to an independent reply.
// Names containing punctuation or spaces can always be quoted.
export function independentStopTarget(message, directory) {
  if (!message) return;
  const line = message.trim().replace(/^(?:请|麻烦)?[ \t]*(?:帮我|替我)?[ \t]*/, '').replace(/[。！!]$/, '');
  const subject = line.match(/^(?:停止|停掉|中止|取消|打断)[ \t]*(.+)$/)?.[1]
    ?? line.match(/^(?:把|将)[ \t]*(.+?)[ \t]*(?:停下|停止|停掉|中止|取消|打断)$/)?.[1];
  if (!subject) return;
  const match = subject.replace(/^(?:会话|专家)[ \t]*(?=[「“"『])/, '')
    .match(/^(「[^」\r\n]+」|“[^”\r\n]+”|"[^"\r\n]+"|『[^』\r\n]+』|[^\s，,。；;？！!?「」“”"『』]{1,512}?)[ \t]*(?:的[ \t]*)?(?:(?:当前|本轮|正在进行|正在执行|正在运行)[ \t]*(?:的[ \t]*)?)?(?:独立)?(?:回复|回答|任务)$/);
  if (!match) return;
  const target = literal(match[1]);
  if (!target || /^(?:全部|所有|其他|其它|你|自己|本会话|当前会话|主bot)$/i.test(match[1])) return;
  const item = uniqueEditTarget(directory, target);
  if (!item || item.worker.mainBot) return;
  return { ...item, target, title: item.worker.title, expertId: expertIdOf(item.profile, item.worker) };
}

export function backgroundStopTarget(message, directory) {
  const match = message?.trim().match(/^(?:请)?(?:停止|结束)「([^」\r\n]+)」的后台任务「([^」\r\n]+)」[。！!]?$/);
  if (!match) return;
  const item = uniqueEditTarget(directory, match[1]);
  if (item) return { ...item, target: match[1], title: item.worker.title, taskId: match[2] };
}
