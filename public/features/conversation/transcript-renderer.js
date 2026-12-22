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
  const expanded = new Set();
  const summaries = new Map();
  const isProcess = message => message.role === 'tool' || message.role === 'thought';
  // Quiet mode: a run of tool/thought rows that is still running shows only its last step (earlier ones fold into it).
  // A finished run folds away entirely behind one summary button. quiet === 'hide' drops both: only the conversation
  // remains, and the live status row still tells what is running.
  function labelMore(button, text, open, icon = true) {
    if (button.dataset.label === text && button.getAttribute('aria-expanded') === String(open)) return;
    button.dataset.label = text;
    button.setAttribute('aria-expanded', String(open));
    if (!icon) { button.replaceChildren(document.createTextNode(text)); return; }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('lucide'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '/icons.svg#chevron-right'); svg.append(use);
    const label = document.createElement('span');
    label.className = 'disclosure-label';
    label.textContent = text;
    button.replaceChildren(svg, label);
  }
  function foldRuns(messages, start, quiet, busy) {
    const box = lastArgs[0];
    const visibleSummaries = new Set();
    const keyOf = transcriptKey;
    const nodeAt = index => index < messages.length ? records.get(keyOf(messages[index], index))?.node : undefined;
    // Re-establishes message order, so DOM moves made by earlier renders or clicks cannot leave steps out of place.
    let previous = null;
    const place = node => {
      if (!node) return;
      if (node.previousSibling !== previous || node.parentNode !== box) box.insertBefore(node, previous ? previous.nextSibling : box.firstChild);
      previous = node;
    };
    for (let index = start; index < messages.length;) {
      if (!isProcess(messages[index])) {
        place(nodeAt(index));
        index++; continue;
      }
      let end = index;
      while (end + 1 < messages.length && isProcess(messages[end + 1])) end++;
      const nodes = [];
      for (let i = index; i <= end; i++) nodes.push(nodeAt(i));
      const hide = quiet === 'hide', runKey = keyOf(messages[index], index), open = !hide && expanded.has(runKey);
      const live = busy && end === messages.length - 1, finished = quiet && !hide && !live, folded = quiet && !hide && live && end > index;
      if (finished) {
        let summary = summaries.get(runKey);
        if (!summary) {
          summary = document.createElement('button');
          summary.type = 'button'; summary.className = 'quiet-more quiet-summary transcript-disclosure'; summary.dataset.run = runKey;
          summaries.set(runKey, summary);
        }
        visibleSummaries.add(runKey);
        labelMore(summary, `${nodes.length} 个步骤`, open);
        summary.setAttribute('aria-label', `${open ? '收起' : '展开'} ${nodes.length} 个步骤`);
        place(summary);
      }
      nodes.forEach(place);
      nodes.forEach((node, i) => {
        if (!node) return;
        const last = i === nodes.length - 1;
        node.classList.toggle('quiet-hidden', hide || (finished || folded) && !open && (finished || !last));
        node.classList.toggle('quiet-rep', folded && last);
        node.classList.toggle('quiet-step-open', finished && open);
        let more = node.querySelector(':scope > summary > .quiet-more');
        if (folded && last) {
          if (!more) {
            more = document.createElement('button'); more.type = 'button'; more.className = 'quiet-more';
            node.querySelector(':scope > summary').append(more);
          }
          more.dataset.run = runKey;
          labelMore(more, `+${nodes.length - 1} 步`, open, false);
          more.setAttribute('aria-label', `${open ? '收起' : '展开'}前 ${nodes.length - 1} 步`);
        } else more?.remove();
      });
      index = end + 1;
    }
    for (const [key, summary] of summaries) {
      if (visibleSummaries.has(key)) continue;
      summary.remove();
      summaries.delete(key);
    }
  }
  let lastArgs;
  return (box, messages, start, { busy = false, pending = '', owner = messages, profileId, sessionId, quiet = false } = {}) => {
    lastArgs = [box, messages, start, quiet, busy];
    if (!box.dataset.quietBound) {
      box.dataset.quietBound = '1';
      box.addEventListener('click', event => {
        const button = event.target.closest?.('.quiet-more');
        if (!button) return;
        event.preventDefault(); event.stopPropagation();
        const key = button.dataset.run;
        if (!expanded.delete(key)) expanded.add(key);
        foldRuns(lastArgs[1], lastArgs[2], lastArgs[3], lastArgs[4]);
      });
    }
    if (source !== owner) { source = owner; records.clear(); summaries.clear(); expanded.clear(); pendingNode = null; clearTranscript(box); }
    // A session reload may render an empty state without changing its owner.
    // Invalidate detached records before rebuilding the transcript.
    if ([...records.values()].some(record => record.node.parentNode !== box)) {
      records.clear(); pendingNode = null;
    }
    if (!records.size) clearTranscript(box);
    const visible = new Set();
    for (let index = start; index < messages.length; index++) {
      const message = messages[index];
      const key = transcriptKey(message, index);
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
      bindMessagePaths(record.node, messages, message, profileId, sessionId);
      visible.add(key);
    }
    for (const [index, record] of records) if (!visible.has(index)) { record.node.remove(); records.delete(index); }
    foldRuns(messages, start, quiet, busy);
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
