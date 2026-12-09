import { estimateOutputTokens } from '../../../shared/policies/output-progress.js';

// Fox owns DeepSeek history, so it can page it. Only the copy sent to the model
// changes; the transcript shown in Fox is stored separately.
//
// Layout, oldest first: pinned user constraints, one cold index, near summaries,
// verbatim turns. Rewriting history breaks the prompt cache, so it happens in
// batches and only when it pays for itself.
const RECENT_TURNS = 3;      // untouched
const FAR_TURNS = 10;        // tool traffic reduced to a stub
const MIN_PAGING_TOKENS = 2000;
const MIN_SUMMARY_TOKENS = 24000;
const MIN_SUMMARY_TURNS = 8;
const MAX_SUMMARY_TURNS = 12;
const IMAGE_COST = 1000;
const NEAR_BLOCKS = 3;
const INDEX_LINES = 20;
const PIN_CHARS = 4000;
const PINNED = '[用户的要求与禁令（原话，持续有效，以靠后的为准）]';
const FAR = '[远期索引]';
const NEAR = '[近期记忆]';
const CONSTRAINT = /以后|今后|从今往后|永远|一律|始终|长期约定|\b(?:from now on|going forward|always|never)\b/i;

const turnStarts = messages => messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
// A page reference leads the stub so later, harsher fading keeps it.
const PAGE = /^〔已换出，[^\n]*〕\n/;
const reference = file => `〔已换出，原文：${file}（read_file 取回，过久会被回收）〕\n`;
const clip = (value, keep) => value.length <= keep * 2 + 200 ? value
  : `${value.slice(0, keep)}\n…[省略 ${value.length - keep * 2} 字]…\n${value.slice(-keep)}`;
function pageOut(value, keep, pageStore) {
  const paged = value.match(PAGE);
  const body = paged ? value.slice(paged[0].length) : value;
  const short = clip(body, keep);
  if (short === body) return value;
  const lead = paged ? paged[0] : reference(pageStore.write(value));
  return lead + short;
}
const size = message => (typeof message.content === 'string' ? estimateOutputTokens(message.content)
  : (message.content || []).reduce((sum, part) => sum + (part.type === 'image_url' ? IMAGE_COST : estimateOutputTokens(part.text)), 0))
  + estimateOutputTokens(message.reasoning_content)
  + (message.tool_calls || []).reduce((sum, call) => sum + estimateOutputTokens(call.function.arguments), 0);
const total = messages => messages.reduce((sum, message) => sum + size(message), 0);

export function cacheHealth(usage) {
  const { cacheRead, uncachedInput } = usage || {};
  if (cacheRead == null || uncachedInput == null || cacheRead + uncachedInput === 0) return null;
  return cacheRead / (cacheRead + uncachedInput);
}

function pressure(messages, window) {
  if (!window) return false;
  return total(messages) >= window * 0.65;
}

export const boundToolOutput = (value, pageStore) => pageOut(value, 2000, pageStore);

function fade(message, far, pageStore) {
  if (message.role === 'tool') return { ...message, content: pageOut(message.content, far ? 100 : 800, pageStore) };
  if (message.role === 'user' && Array.isArray(message.content)) {
    return { ...message, content: message.content.map(part => part.type === 'image_url' ? { type: 'text', text: '[较早的图片已移出上下文]' } : part) };
  }
  if (far && message.tool_calls) {
    // Arguments must stay valid JSON.
    return { ...message, tool_calls: message.tool_calls.map(call => {
      const args = call.function.arguments;
      if (args.length <= 400 || args.startsWith('{"omitted":"〔已换出，')) return call;
      return { ...call, function: { ...call.function, arguments: JSON.stringify({ omitted: pageOut(args, 100, pageStore) }) } };
    }) };
  }
  return message;
}

// Returns the faded history, or the same array while fading would not pay off.
export function fadeHistory(messages, pageStore, { hitRate = null, window } = {}) {
  const starts = turnStarts(messages);
  if (starts.length <= RECENT_TURNS || ((hitRate == null || hitRate >= 0.5) && !pressure(messages, window))) return messages;
  const recent = starts.at(-RECENT_TURNS), far = starts.at(-FAR_TURNS) ?? 0;
  const apply = store => messages.map((message, index) => index < recent ? fade(message, index < far, store) : message);
  // Measure first, so nothing is written for a batch that is not taken.
  const trial = apply({ write: () => 'page' });
  const saved = total(messages) - total(trial);
  return saved >= MIN_PAGING_TOKENS ? apply(pageStore) : messages;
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
    for (const line of parts.filter(part => !part.startsWith('<')).join('\n').split('\n').map(line => line.trim())) {
      if (!line || line.length > 300 || !CONSTRAINT.test(line)) continue;
      const previousIndex = lines.indexOf(line);
      if (previousIndex !== -1) lines.splice(previousIndex, 1);
      lines.push(line);
    }
  }
  while (lines.join('\n').length > PIN_CHARS) lines.shift();
  return lines.length ? block(PINNED, lines.join('\n')) : null;
}

function layeringCut(messages, { hitRate = null, window } = {}) {
  const starts = turnStarts(messages);
  const pressured = pressure(messages, window);
  if (starts.length < (pressured ? RECENT_TURNS + 1 : MIN_SUMMARY_TURNS)) return null;
  const cut = starts[Math.min(MAX_SUMMARY_TURNS, starts.length - RECENT_TURNS)];
  if (pressured || (hitRate != null && hitRate < 0.5 && total(messages.slice(0, cut)) >= MIN_SUMMARY_TOKENS)) return cut;
  return null;
}

// Old turns become a near summary made from the originals. A near block that ages
// out keeps only its index line and page; the oldest lines are dropped. The page store owns retention.
export async function layerHistory(messages, summarize, pageStore, options) {
  const cut = layeringCut(messages, options);
  if (cut == null) return messages;
  const head = messages.slice(0, cut);
  const evicted = head.filter(message => ![PINNED, FAR, NEAR].some(label => labelled(label)(message)));
  const transcript = memoryTranscript(evicted);
  const summary = await summarize(transcript,
    '把历史记录压缩成索引式记忆。第一行用一句话概括这段做了什么、结论如何；之后每条一行：用户要求、已完成事项、涉及的文件路径、未完成事项。不超过 1500 字，只输出记忆。');
  const near = [...head.filter(labelled(NEAR)), block(NEAR, `${summary.trim()}\n${reference(pageStore.write(transcript)).trim()}`)];
  const index = head.find(labelled(FAR))?.content.split('\n').slice(1) || [];
  for (const sinking of near.splice(0, Math.max(0, near.length - NEAR_BLOCKS))) {
    const lines = sinking.content.split('\n').slice(1);
    index.push(`${lines[0].slice(0, 200)} ${lines.at(-1)}`);
  }
  index.splice(0, Math.max(0, index.length - INDEX_LINES));
  const pinned = pin(head.find(labelled(PINNED)), evicted);
  return [...(pinned ? [pinned] : []), ...(index.length ? [block(FAR, index.join('\n'))] : []), ...near, ...messages.slice(cut)];
}

// Tool events are historical data for a summary request, with no active tool schema.
export function memoryTranscript(messages) {
  return messages.map(message => `## ${message.role}\n${textOf(message.content)}${(message.tool_calls || [])
    .map(call => `\n> ${call.function.name} ${call.function.arguments}`).join('')}`).join('\n\n');
}
