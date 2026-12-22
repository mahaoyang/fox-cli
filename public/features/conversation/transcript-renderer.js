import { renderStepGroups } from './step-groups.js';
import { bindMessagePaths } from './local-paths.js';
import { renderTranscriptMessage, enhanceTranscript } from './transcript.js';
import { transcriptKey } from './transcript-key.js';

// The task queue lives at the end of the transcript. It owns its DOM (open editors included), so clearing or
// appending messages must never detach it.
const transcriptTail = box => box.querySelector(':scope > [data-transcript-tail]');
export function clearTranscript(box) {
  const tail = transcriptTail(box);
  for (const node of [...box.childNodes]) if (node !== tail) node.remove();
}

// Retain unchanged DOM, including disclosure state and text selections, during streaming.
export function createTranscriptRenderer() {
  let source, records = new Map(), pendingNode;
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
  const summaries = new Map();
  let groups;
  return (box, messages, start, { busy = false, pending = '', owner = messages, profileId, sessionId, quiet = false } = {}) => {
    if (!box.dataset.quietBound) {
      box.dataset.quietBound = '1';
      box.addEventListener('click', event => {
        const button = event.target.closest?.('.quiet-more');
        if (!button) return;
        event.preventDefault(); event.stopPropagation();
        const key = button.dataset.run;
        if (!expanded.delete(key)) expanded.add(key);
        renderStepGroups(groups);
      });
    }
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
      records.clear(); summaries.clear(); pendingNode = null;
    }
    if (!records.size) clearTranscript(box);
    const visible = new Set();
    for (let index = start; index < messages.length; index++) {
      const message = messages[index];
      const key = transcriptKey(message, index);
      const values = [index, message.role, message.text, message.title, message.status, message.input, message.output, message.error, message.final, message.credits, message.creditsEstimated, busy && index === messages.length - 1];
      let record = records.get(key);
      if (!record || values.some((value, i) => value !== record.values[i])) {
        if (record) rememberDetails(key, record.node);
        const openDetails = new Set(details.get(key)?.map(id => id.replace('@', String(index))));
        const template = document.createElement('template');
        template.innerHTML = renderTranscriptMessage(message, index, { openDetails, streaming: values.at(-1) });
        const node = template.content.firstElementChild;
        node.dataset.messageKey = key;
        enhanceTranscript(node, index, openDetails);
        if (record) record.node.replaceWith(node);
        record = { node, values }; records.set(key, record);
      }
      bindMessagePaths(record.node, messages, message, profileId, sessionId);
      visible.add(key);
    }
    for (const [index, record] of records) if (!visible.has(index)) { rememberDetails(index, record.node); record.node.remove(); records.delete(index); }
    groups = { box, messages, start, quiet, busy, records, summaries, expanded };
    renderStepGroups(groups);
    if (!pending) { pendingNode?.node.remove(); pendingNode = null; }
    else {
      if (!pendingNode || pendingNode.html !== pending) {
        const template = document.createElement('template'); template.innerHTML = pending;
        const next = template.content.firstElementChild;
        if (pendingNode?.node.hasAttribute('data-live-status') && next.hasAttribute('data-live-status')) {
          const node = pendingNode.node;
          node.dataset.liveStatus = next.dataset.liveStatus;
          node.setAttribute('aria-label', next.getAttribute('aria-label'));
          const labelEl = node.querySelector('.reply-activity-label'), nextLabelEl = next.querySelector('.reply-activity-label');
          if (nextLabelEl.childElementCount) labelEl.replaceChildren(...nextLabelEl.childNodes);
          else labelEl.textContent = nextLabelEl.textContent;
          const text = node.querySelector('.reply-tail') || node.querySelector('.receiving-text'), nextText = next.querySelector('.reply-tail') || next.querySelector('.receiving-text');
          if (text.querySelector('#compact-elapsed') && nextText.querySelector('#compact-elapsed')) text.firstElementChild.textContent = nextText.firstElementChild.textContent;
          else if (nextText.childElementCount) text.replaceChildren(...nextText.childNodes);
          else text.textContent = nextText.textContent;
          pendingNode.html = pending;
        } else {
          pendingNode?.node.remove();
          pendingNode = { node: next, html: pending };
        }
      }
      const tail = transcriptTail(box), node = pendingNode.node;
      if (node.parentNode !== box || node.nextSibling !== tail) box.insertBefore(node, tail);
    }
  };
}
