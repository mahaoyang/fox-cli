import { updatePendingRow, updateTranscriptRow } from './transcript-update.js';
import { createStepGroups, isProcess } from './step-groups.js';
import { bindMessagePaths } from './local-paths.js';
import { transcriptKey } from './transcript-key.js';
import { joinUserRuns } from './user-runs.js';
import { createTyping } from './typing.js';

// The task queue lives at the end of the transcript. It owns its DOM (open editors included), so clearing or
// appending messages must never detach it.
const transcriptTail = box => box.querySelector(':scope > [data-transcript-tail]');
// The live status row ends the transcript, above waiting tasks. A message on its way in already stands where it
// will land: above the status row.
export function placeLiveRow(box, node = box.querySelector(':scope > [data-live-status]')) {
  const tail = transcriptTail(box), next = tail?.classList.contains('is-arriving') ? null : tail;
  if (node && (node.parentNode !== box || node.nextSibling !== next)) box.insertBefore(node, next);
}
export function clearTranscript(box) {
  const tail = transcriptTail(box);
  for (const node of [...box.childNodes]) if (node !== tail) node.remove();
}

// Retain unchanged DOM, including disclosure state and text selections, during streaming.
export function createTranscriptRenderer() {
  let source, pendingNode, newest;
  const records = new Map();
  const typing = createTyping(key => records.get(key)?.node);
  const sessions = new Map();
  const transient = new WeakMap();
  const cacheFor = owner => owner && typeof owner === 'object' ? transient : sessions;
  let expanded = new Set(), details = new Map();
  function rememberDetails(key, node) {
    // DOM detail IDs include the row offset, which changes when history is prepended.
    const open = new Set([...node.querySelectorAll('details[data-detail][open]')].map(detail => detail.dataset.detail));
    if (node.matches('details[data-detail][open]')) open.add(node.dataset.detail);
    if (open.size) details.set(key, [...open].map(id => id.replace(/\d+/, '@')));
    else details.delete(key);
  }
  const renderStepGroups = createStepGroups();
  return (box, messages, start, { busy = false, pending = '', owner = messages, profileId, sessionId, quiet = false } = {}) => {
    // History loading may detach the old nodes before the next session renders.
    if (source !== owner || [...records.values()].some(record => record.node.parentNode !== box)) {
      for (const [key, record] of records) rememberDetails(key, record.node);
      if (source !== owner) {
        if (expanded.size || details.size) cacheFor(source).set(source, { expanded, details });
        const saved = cacheFor(owner).get(owner);
        cacheFor(owner).delete(owner);
        expanded = saved?.expanded ?? new Set();
        details = saved?.details ?? new Map();
        source = owner;
      }
      records.clear();
      typing.stop();
      pendingNode = null;
    }
    if (!records.size) clearTranscript(box);
    // Only messages sent since the last render are typed in, not loaded history or runs joined by a display setting.
    const known = records.size ? messages.lastIndexOf(newest) : -1;
    newest = messages.at(-1);
    const visible = new Set();
    const { joined, followers, members, revisions } = joinUserRuns(messages, start, message => quiet === 'hide' && isProcess(message));
    for (let index = start; index < messages.length; index++) {
      if (followers.has(index)) continue;
      const message = joined.get(index) ?? messages[index];
      const key = transcriptKey(message, index);
      const streaming = message.role === 'assistant' && busy && index === messages.length - 1 && !message.final;
      const values = [message.text, message.title, message.status, message.input, message.output,
        message.error, message.final, message.credits, message.creditsEstimated, streaming];
      let record = records.get(key);
      const moved = record && record.index !== index;
      if (!record || moved || values.some((value, i) => value !== record.values[i])) {
        if (moved) rememberDetails(key, record.node);
        const openDetails = new Set(details.get(key)?.map(id => id.replace('@', String(index))));
        const incoming = record && !moved && known >= 0 && members.get(index)?.find(at => at > known);
        const previous = incoming && record.node.querySelector('.message-bubble');
        const node = updateTranscriptRow(moved ? null : record?.node, message, index, { openDetails, streaming });
        if (node !== record?.node) {
          node.dataset.messageKey = key;
          record?.node.replaceWith(node);
        }
        record = { index, node, values };
        records.set(key, record);
        if (previous && revisions.has(incoming)) typing.revise(key, previous);
        else if (previous) typing.start(key, previous.textContent.length);
      }
      // Earlier history can fold the row being read into a longer one; scroll restoration still finds it.
      record.node.joinedKeys = members.get(index)?.map(at => transcriptKey(messages[at], at));
      bindMessagePaths(record.node, messages, message, profileId, sessionId);
      visible.add(key);
    }
    for (const [key, record] of records) {
      if (visible.has(key)) continue;
      rememberDetails(key, record.node);
      record.node.remove();
      records.delete(key);
    }
    renderStepGroups({ box, messages, start, quiet, busy, records, expanded });
    if (!pending) {
      pendingNode?.node.remove();
      pendingNode = null;
      return;
    }
    pendingNode = updatePendingRow(pendingNode, pending);
    placeLiveRow(box, pendingNode.node);
  };
}
