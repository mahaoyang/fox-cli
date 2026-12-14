import { toolPaths } from '../../shared/policies/tool-paths.js';
import { contentText } from '../../shared/policies/content.js';

// ACP streams can emit one update per output chunk. Persist one bounded card per
// invocation; the live update is still published untouched to the renderer.
export const TOOL_HISTORY_OUTPUT_BYTES = 16 * 1024;
export const TOOL_HISTORY_INPUT_BYTES = 8 * 1024;
const utf8 = new TextEncoder();
const OUTPUT_MARKER = '\n… (Fox 历史预览已截断)';
const INPUT_MARKER = '… (Fox 历史输入已截断)';

function appendUtf8(current, value, limit) {
  const remaining = limit - utf8.encode(current).length;
  if (remaining <= 0) return { text: current, truncated: value.length > 0 };
  let text = '', used = 0;
  for (const char of value) {
    const size = utf8.encode(char).length;
    if (used + size > remaining) return { text: current + text, truncated: true };
    text += char; used += size;
  }
  return { text: current + text, truncated: false };
}

function eventKey(packet, update) {
  return JSON.stringify([packet.sessionId || '', packet.historyOrigin || '', update.toolCallId]);
}

function createCard(packet, update) {
  return {
    packet: { ...packet, update: { ...update } },
    title: update.title || update.kind,
    status: update.status,
    input: '', output: '', inputTruncated: false, outputTruncated: false,
  };
}

function absorb(card, update) {
  const u = card.packet.update;
  for (const key of ['title', 'kind', 'status', '_meta']) if (update[key] !== undefined) u[key] = update[key];
  if (update.locations != null) u.locations = update.locations;
  if (update.cwd || update.rawInput != null) {
    const { cwd, paths } = toolPaths(update);
    if (cwd) u.cwd = cwd;
    if (!u.locations?.length && paths) u.locations = paths.map(path => ({ path }));
  }
  if (update.rawInput !== undefined) {
    const input = appendUtf8('', contentText(update.rawInput), TOOL_HISTORY_INPUT_BYTES);
    card.input = input.text; card.inputTruncated ||= input.truncated;
  }
  if (update.outputDelta !== undefined) {
    const output = appendUtf8(card.output, String(update.outputDelta), TOOL_HISTORY_OUTPUT_BYTES);
    card.output = output.text; card.outputTruncated ||= output.truncated;
  } else if (update.content !== undefined || update.rawOutput !== undefined) {
    const output = appendUtf8('', contentText(update.content ?? update.rawOutput), TOOL_HISTORY_OUTPUT_BYTES);
    card.output = output.text; card.outputTruncated = output.truncated;
  }
  u.sessionUpdate = 'tool_call_update';
  delete u.outputDelta; delete u.content; delete u.rawOutput; delete u.rawInput;
  if (card.input) u.rawInput = card.input + (card.inputTruncated ? INPUT_MARKER : '');
  if (card.output || card.outputTruncated) u.content = [{ type: 'text', text: card.output + (card.outputTruncated ? OUTPUT_MARKER : '') }];
  u.foxHistoryCompacted = true;
}

function isToolUpdate(packet) {
  const update = packet?.update || packet;
  return ['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) && update.toolCallId != null;
}

// Migrate existing persisted arrays on load and establish the O(1) event index.
export function compactToolHistory(events = []) {
  const cards = new Map(), length = events.length;
  let write = 0;
  for (let read = 0; read < length; read++) {
    const packet = events[read];
    if (!isToolUpdate(packet)) { events[write++] = packet; continue; }
    const update = packet.update || packet, key = eventKey(packet, update);
    let card = cards.get(key);
    if (!card) {
      card = createCard(packet, update); card.index = write; cards.set(key, card);
      // Reserve the first invocation position so transcript ordering is stable.
      events[write++] = card.packet;
    }
    absorb(card, update);
    events[card.index] = card.packet;
  }
  events.length = write;
  return events;
}

const indexes = new WeakMap();
function getIndex(events) {
  let index = indexes.get(events);
  if (!index) {
    index = new Map();
    for (let i = 0; i < events.length; i++) if (isToolUpdate(events[i])) index.set(eventKey(events[i], events[i].update || events[i]), i);
    indexes.set(events, index);
  }
  return index;
}

// Fold only plain adjacent text deltas. Unknown fields, replacements and message
// boundaries are retained verbatim. Bound each segment to avoid quadratic large
// string concatenation and preserve the untouched live packet.
function appendTextDelta(events, packet) {
  const previous = events.at(-1), update = packet?.update, old = previous?.update;
  if (!update || !old || !['agent_message_chunk', 'agent_thought_chunk'].includes(update.sessionUpdate)) return false;
  if (old.sessionUpdate !== update.sessionUpdate || old.messageId !== update.messageId || previous.sessionId !== packet.sessionId) return false;
  const plain = p => Object.keys(p).every(key => ['sessionId', 'update'].includes(key))
    && Object.keys(p.update).every(key => ['sessionUpdate', 'messageId', 'content'].includes(key))
    && p.update.content?.type === 'text'
    && typeof p.update.content.text === 'string'
    && Object.keys(p.update.content).every(key => ['type', 'text'].includes(key));
  if (!plain(packet) || !plain(previous)) return false;
  const text = old.content.text + update.content.text;
  if (text.length > 32768) return false;
  events[events.length - 1] = { ...previous, update: { ...old, content: { type: 'text', text } } };
  return true;
}

function isTitleOnlyInfoUpdate(packet) {
  const u = packet?.update;
  return u?.sessionUpdate === 'session_info_update' && typeof u.title === 'string' && !u._meta;
}

function isUsageUpdate(packet) {
  return packet?.update?.sessionUpdate === 'usage_update';
}

function appendNoiseDeduplicated(events, packet) {
  if (isUsageUpdate(packet)) {
    const previous = events.at(-1);
    if (previous && isUsageUpdate(previous) && previous.sessionId === packet.sessionId) {
      events[events.length - 1] = packet;
      return true;
    }
    return false;
  }
  if (isTitleOnlyInfoUpdate(packet)) {
    for (let i = events.length - 1; i >= 0; i--) {
      if (!isTitleOnlyInfoUpdate(events[i]) || events[i].sessionId !== packet.sessionId) continue;
      if (events[i].update.title === packet.update.title) return true;
      if (i === events.length - 1) { events[i] = packet; return true; }
      break;
    }
    return false;
  }
  return false;
}

export function appendStoredAcpEvent(events, packet) {
  if (!isToolUpdate(packet)) {
    if (!appendTextDelta(events, packet) && !appendNoiseDeduplicated(events, packet)) events.push(packet);
    return;
  }
  const update = packet.update || packet, index = getIndex(events), key = eventKey(packet, update);
  let position = index.get(key), card;
  if (position === undefined) {
    card = createCard(packet, update); position = events.length; index.set(key, position); events.push(card.packet);
  } else {
    // Rebuild this compact card from its bounded representation, then absorb the
    // next delta. This keeps indexing independent of tool output length.
    const old = events[position], oldUpdate = old.update || old;
    card = createCard(old, oldUpdate);
    const savedText = contentText(oldUpdate.content);
    const output = appendUtf8('', savedText.replace(OUTPUT_MARKER, ''), TOOL_HISTORY_OUTPUT_BYTES);
    card.output = output.text;
    card.outputTruncated = oldUpdate.foxHistoryCompacted && savedText.endsWith(OUTPUT_MARKER);
    const savedInput = contentText(oldUpdate.rawInput);
    card.input = savedInput.replace(INPUT_MARKER, '');
    card.inputTruncated = savedInput.endsWith(INPUT_MARKER);
    card.packet = old;
  }
  absorb(card, update); events[position] = card.packet;
}
