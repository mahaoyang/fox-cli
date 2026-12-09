// Fox owns DeepSeek history, so it can page it. Only the copy sent to the model
// changes; the transcript shown in Fox is stored separately.
//
// Layout, oldest first: pinned user constraints, one cold index, near summaries,
// verbatim turns. Rewriting history breaks the prompt cache, so it happens in
// batches and only when it pays for itself.
const RECENT_TURNS = 3;      // untouched
const FAR_TURNS = 10;        // tool traffic reduced to a stub
const BATCH_CHARS = 40000;   // minimum saving while the cache is warm
const COLD_CHARS = 8000;     // minimum saving once the cache has expired anyway
const CACHE_TTL = 60 * 60 * 1000;
const PAYBACK = 12.5;        // cache write price over cache read price
const HORIZON = 20;          // requests a session is expected to still make
const CEILING = 400000;      // fade regardless once the history is this large
const IMAGE_COST = 4000;
const SUMMARIZE_AT = 24;     // turns held verbatim before the oldest are summarised
const SUMMARIZE_TURNS = 12;
const NEAR_BLOCKS = 3;
const INDEX_LINES = 20;
const PIN_CHARS = 4000;
const PINNED = '[用户的要求与禁令（原话，持续有效，以靠后的为准）]';
const FAR = '[远期索引]';
const NEAR = '[近期记忆]';
const CONSTRAINT = /不要|不能|不得|禁止|必须|务必|只能|只要|只许|别[再动改用把]|注意|记住|以后|统一|\b(?:must|never|always|do not|don't|only)\b/i;

const turnStarts = messages => messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
// A page reference leads the stub so later, harsher fading keeps it.
const PAGE = /^〔已换出，[^\n]*〕\n/;
const reference = file => `〔已换出，原文：${file}（read_file 取回，过久会被回收）〕\n`;
const pageFiles = value => [...value.matchAll(/原文：(.+?\.txt)（/g)].map(match => match[1]);
const clip = (value, keep) => value.length <= keep * 2 + 200 ? value
  : `${value.slice(0, keep)}\n…[省略 ${value.length - keep * 2} 字]…\n${value.slice(-keep)}`;
// `source` marks a clean page: it can be fetched again, so nothing is stored.
function pageOut(value, keep, pageStore, source) {
  const paged = value.match(PAGE);
  const body = paged ? value.slice(paged[0].length) : value;
  const short = clip(body, keep);
  if (short === body) return value;
  const lead = paged ? paged[0] : source ? `〔已换出，需要时重新读取 ${source}〕\n` : reference(pageStore.write(value));
  return lead + short;
}
const size = message => (typeof message.content === 'string' ? message.content.length
  : (message.content || []).reduce((sum, part) => sum + (part.type === 'image_url' ? IMAGE_COST : part.text?.length || 0), 0))
  + (message.tool_calls || []).reduce((sum, call) => sum + call.function.arguments.length, 0);
const total = messages => messages.reduce((sum, message) => sum + size(message), 0);

function readSources(messages) {
  const sources = new Map();
  for (const call of messages.flatMap(message => message.tool_calls || [])) {
    if (call.function.name !== 'read_file') continue;
    try { sources.set(call.id, JSON.parse(call.function.arguments).path); } catch {}
  }
  return sources;
}

function fade(message, far, pageStore, sources) {
  if (message.role === 'tool') return { ...message, content: pageOut(message.content, far ? 100 : 800, pageStore, sources.get(message.tool_call_id)) };
  if (message.role === 'user' && Array.isArray(message.content)) {
    return { ...message, content: message.content.map(part => part.type === 'image_url' ? { type: 'text', text: '[较早的图片已移出上下文]' } : part) };
  }
  if (far && message.tool_calls) {
    // Arguments must stay valid JSON.
    return { ...message, tool_calls: message.tool_calls.map(call => call.function.arguments.length <= 400 ? call
      : { ...call, function: { ...call.function, arguments: JSON.stringify({ omitted: pageOut(call.function.arguments, 100, pageStore) }) } }) };
  }
  return message;
}

// Returns the faded history, or the same array while fading would not pay off.
export function fadeHistory(messages, pageStore, { idle = 0 } = {}) {
  const starts = turnStarts(messages);
  if (starts.length <= RECENT_TURNS) return messages;
  const recent = starts.at(-RECENT_TURNS), far = starts.at(-FAR_TURNS) ?? 0;
  const sources = readSources(messages);
  const apply = store => messages.map((message, index) => index < recent ? fade(message, index < far, store, sources) : message);
  // Measure first, so nothing is written for a batch that is not taken.
  const trial = apply({ write: () => 'page' });
  const saved = total(messages) - total(trial);
  let worth = saved >= COLD_CHARS && idle >= CACHE_TTL;
  if (!worth && saved >= BATCH_CHARS) {
    // Everything after the first change has to be written to the cache again.
    const rewritten = total(trial.slice(trial.findIndex((message, index) => size(message) !== size(messages[index]))));
    worth = PAYBACK * rewritten / saved <= HORIZON || total(messages) >= CEILING;
  }
  return worth ? apply(pageStore) : messages;
}

const block = (label, content) => ({ role: 'system', content: `${label}\n${content}` });
const labelled = label => message => message.role === 'system' && message.content.startsWith(label);
const textOf = content => typeof content === 'string' ? content
  : (content || []).map(part => part.text || '[图片]').join('\n');

// The user's own constraint lines survive verbatim; they are never paraphrased.
function pin(previous, evicted) {
  const lines = previous ? previous.content.split('\n').slice(1) : [];
  for (const message of evicted.filter(message => message.role === 'user')) {
    const parts = typeof message.content === 'string' ? [message.content] : (message.content || []).map(part => part.text || '');
    // Text opening with a tag was added by Fox, not typed by the user.
    for (const line of parts.filter(part => !part.startsWith('<')).join('\n').split('\n').map(line => line.trim())) {
      if (line && line.length <= 300 && CONSTRAINT.test(line) && !lines.includes(line)) lines.push(line);
    }
  }
  while (lines.join('\n').length > PIN_CHARS) lines.shift();
  return lines.length ? block(PINNED, lines.join('\n')) : null;
}

export const needsLayering = messages => turnStarts(messages).length >= SUMMARIZE_AT;

// Old turns become a near summary made from the originals. A near block that ages
// out keeps only its index line and page; the oldest lines and pages are deleted.
export async function layerHistory(messages, summarize, pageStore) {
  if (!needsLayering(messages)) return messages;
  const cut = turnStarts(messages)[SUMMARIZE_TURNS];
  const head = messages.slice(0, cut);
  const evicted = head.filter(message => ![PINNED, FAR, NEAR].some(label => labelled(label)(message)));
  const summary = await summarize(evicted,
    '把以上对话压缩成索引式记忆。第一行用一句话概括这段做了什么、结论如何；之后每条一行：用户要求、已完成事项、涉及的文件路径、未完成事项。不超过 1500 字，只输出记忆。');
  const transcript = evicted.map(message => `## ${message.role}\n${textOf(message.content)}${(message.tool_calls || []).map(call => `\n> ${call.function.name} ${call.function.arguments}`).join('')}`).join('\n\n');
  const near = [...head.filter(labelled(NEAR)), block(NEAR, `${summary.trim()}\n${reference(pageStore.write(transcript)).trim()}`)];
  const index = head.find(labelled(FAR))?.content.split('\n').slice(1) || [];
  for (const sinking of near.splice(0, Math.max(0, near.length - NEAR_BLOCKS))) {
    const lines = sinking.content.split('\n').slice(1);
    index.push(`${lines[0].slice(0, 200)} ${lines.at(-1)}`);
  }
  for (const line of index.splice(0, Math.max(0, index.length - INDEX_LINES))) pageFiles(line).forEach(file => pageStore.remove(file));
  const pinned = pin(head.find(labelled(PINNED)), evicted);
  return [...(pinned ? [pinned] : []), ...(index.length ? [block(FAR, index.join('\n'))] : []), ...near, ...messages.slice(cut)];
}
