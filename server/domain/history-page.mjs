import { readContextUpdate } from '../../shared/policies/context-usage/index.js';

export const HISTORY_PAGE_SIZE = 64;
const PAGE_BYTE_BUDGET = 192 * 1024;
const encoder = new TextEncoder();

// Page boundaries use stored event positions, which also identify DOM rows.
export function historyPage(events, before = events.length, context) {
  const end = Math.min(before, events.length);
  const start = Math.max(0, end - HISTORY_PAGE_SIZE);
  return boundPage(events.slice(start, end), start, context);
}

export function boundPage(events, start, context) {
  let index = events.length, bytes = 0;
  while (index > 0) {
    const weight = encoder.encode(JSON.stringify(events[index - 1])).length;
    if (bytes && bytes + weight > PAGE_BYTE_BUDGET) break;
    bytes += weight;
    index--;
  }
  // Prefer a nearby user turn boundary without making a single long turn
  // consume an unbounded page.
  if (start + index > 0) {
    const turn = events.slice(index, index + 12).findIndex(packet =>
      (packet.update || packet).sessionUpdate === 'user_message_chunk');
    if (turn > 0) index += turn;
  }
  start += index;
  return { events: events.slice(index), start, before: start || null, context };
}

export function historyContext(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const packet = events[i];
    const update = packet.update || packet;
    if (!packet.historyOnly && !update._meta?.fox?.live && readContextUpdate(update) !== undefined) return update;
  }
}
