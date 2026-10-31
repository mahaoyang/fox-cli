import { renderTranscriptMessage, enhanceTranscript } from './transcript.js';

// Retain unchanged DOM, including disclosure state and text selections, during streaming.
export function createTranscriptRenderer() {
  let source, records = new Map(), pendingNode;
  return (box, messages, start, { busy = false, pending = '', owner = messages } = {}) => {
    if (source !== owner) { source = owner; records.clear(); pendingNode = null; box.replaceChildren(); }
    // A session reload may render an empty state without changing its owner.
    // Invalidate detached records before rebuilding the transcript.
    if ([...records.values()].some(record => record.node.parentNode !== box)) {
      records.clear(); pendingNode = null;
    }
    if (!records.size) box.replaceChildren();
    const visible = new Set();
    let previous = null;
    for (let index = start; index < messages.length; index++) {
      const message = messages[index];
      const key = String(message.id ?? message.messageId ?? index);
      const values = [message.role, message.text, message.title, message.status, message.input, message.output, message.error, message.final, message.credits, message.creditsEstimated, busy && index === messages.length - 1];
      let record = records.get(key);
      if (!record || values.some((value, i) => value !== record.values[i])) {
        const openDetails = new Set([...record?.node.querySelectorAll('details[data-detail][open]') || []].map(node => node.dataset.detail));
        if (record?.node.matches('details[data-detail][open]')) openDetails.add(record.node.dataset.detail);
        const template = document.createElement('template');
        template.innerHTML = renderTranscriptMessage(message, index, { openDetails, streaming: values.at(-1) });
        const node = template.content.firstElementChild;
        node.dataset.messageKey = key;
        enhanceTranscript(node, index, openDetails);
        if (record) record.node.replaceWith(node);
        record = { node, values }; records.set(key, record);
      }
      if (record.node.previousSibling !== previous || record.node.parentNode !== box) box.insertBefore(record.node, previous ? previous.nextSibling : box.firstChild);
      previous = record.node; visible.add(key);
    }
    for (const [index, record] of records) if (!visible.has(index)) { record.node.remove(); records.delete(index); }
    if (!pending) { pendingNode?.node.remove(); pendingNode = null; }
    else {
      if (!pendingNode || pendingNode.html !== pending) {
        const template = document.createElement('template'); template.innerHTML = pending;
        const next = template.content.firstElementChild;
        if (pendingNode?.node.hasAttribute('data-live-status') && next.hasAttribute('data-live-status')) {
          const node = pendingNode.node;
          node.dataset.liveStatus = next.dataset.liveStatus;
          node.setAttribute('aria-label', next.getAttribute('aria-label'));
          node.querySelector('.reply-activity-label').textContent = next.querySelector('.reply-activity-label').textContent;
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
      if (box.lastChild !== pendingNode.node) box.append(pendingNode.node);
    }
  };
}
