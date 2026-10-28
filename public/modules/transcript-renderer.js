import { renderTranscriptMessage, enhanceTranscript } from './transcript.js';

// Retain unchanged DOM, including disclosure state and text selections, during streaming.
export function createTranscriptRenderer() {
  let source, records = new Map(), pendingNode;
  return (box, messages, start, { busy = false, pending = '' } = {}) => {
    if (source !== messages) { source = messages; records.clear(); pendingNode = null; box.replaceChildren(); }
    if (!records.size) box.replaceChildren();
    const visible = new Set();
    let previous = null;
    for (let index = start; index < messages.length; index++) {
      const message = messages[index];
      const values = [message.role, message.text, message.title, message.status, message.input, message.output, message.error, message.final, message.credits, busy && index === messages.length - 1];
      let record = records.get(index);
      if (!record || values.some((value, i) => value !== record.values[i])) {
        const openDetails = new Set([...record?.node.querySelectorAll('details[data-detail][open]') || []].map(node => node.dataset.detail));
        if (record?.node.matches('details[data-detail][open]')) openDetails.add(record.node.dataset.detail);
        const template = document.createElement('template');
        template.innerHTML = renderTranscriptMessage(message, index, { openDetails, streaming: values.at(-1) });
        const node = template.content.firstElementChild;
        enhanceTranscript(node, index, openDetails);
        if (record) record.node.replaceWith(node);
        record = { node, values }; records.set(index, record);
      }
      if (record.node.previousSibling !== previous || record.node.parentNode !== box) box.insertBefore(record.node, previous ? previous.nextSibling : box.firstChild);
      previous = record.node; visible.add(index);
    }
    for (const [index, record] of records) if (!visible.has(index)) { record.node.remove(); records.delete(index); }
    if (!pending) { pendingNode?.node.remove(); pendingNode = null; }
    else {
      if (!pendingNode || pendingNode.html !== pending) {
        pendingNode?.node.remove();
        const template = document.createElement('template'); template.innerHTML = pending;
        pendingNode = { node: template.content.firstElementChild, html: pending };
      }
      box.append(pendingNode.node);
    }
  };
}
