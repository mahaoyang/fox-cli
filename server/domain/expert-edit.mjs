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

// Resolve one complete imperative, never an example embedded in other text.
// A bare name and a name with a reply suffix can denote different sessions.
function namedExpert(raw, directory) {
  const name = raw.trim().replace(/^(?:会话|专家)[ \t]*(?=[「“"『])/, '');
  if (!/^(?:「[^」\r\n]+」|“[^”\r\n]+”|"[^"\r\n]+"|『[^』\r\n]+』|[^，,。；;？！!?「」“”"『』\r\n]{1,512})$/.test(name) ||
      /^(?:全部|所有|其他|其它|你|自己|本会话|当前会话|主\s*bot)$/i.test(name)) return;
  const target = literal(name);
  const item = target && uniqueEditTarget(directory, target);
  if (!item || item.worker.mainBot) return;
  return { ...item, target, title: item.worker.title, expertId: expertIdOf(item.profile, item.worker) };
}

function imperative(message) {
  const line = message?.trim();
  if (!line || line.length > 1024 || /[\r\n]/.test(line)) return;
  return line.replace(/^(?:请|麻烦)?[ \t]*(?:帮我|替我)?[ \t]*/, '').replace(/[。！!]$/, '');
}

export function independentStopTarget(message, directory) {
  const line = imperative(message);
  const subject = line?.match(/^(?:停止|停掉|停下|中止|取消|打断)[ \t]*(.+)$/)?.[1]
    ?? line?.match(/^(?:把|将)[ \t]*(.+?)[ \t]*(?:停下|停止|停掉|中止|取消|打断)$/)?.[1];
  if (!subject || /后台任务$/.test(subject)) return;
  const rows = [...directory];
  const suffix = subject.match(/^(.+?)[ \t]*(?:的[ \t]*)?(?:(?:当前|本轮|正在进行|正在执行|正在运行)[ \t]*(?:的[ \t]*)?)?(?:独立)?(?:回复|回答|任务)$/);
  const bare = namedExpert(subject, rows);
  if (!suffix) return bare;
  if (bare) return;
  return namedExpert(suffix[1], rows);
}

export function expertQueueTarget(message, directory) {
  const match = imperative(message)?.match(/^(暂停|恢复|继续|清空)[ \t]*(.+?)[ \t]*(?:的[ \t]*)?(?:待发)?队列$/);
  if (!match) return;
  const item = namedExpert(match[2], directory);
  if (item) return { ...item, action: { 暂停: 'pauseQueue', 恢复: 'resumeQueue', 继续: 'resumeQueue', 清空: 'clearQueue' }[match[1]] };
}

export function backgroundStopTarget(message, directory) {
  const match = message?.trim().match(/^(?:请)?(?:停止|结束)「([^」\r\n]+)」的后台任务「([^」\r\n]+)」[。！!]?$/);
  if (!match) return;
  const item = uniqueEditTarget(directory, match[1]);
  if (item) return { ...item, target: match[1], title: item.worker.title, taskId: match[2] };
}
