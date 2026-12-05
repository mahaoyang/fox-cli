import { renderTranscriptMessage, enhanceTranscript } from './transcript.js';
import { transcriptKey } from './transcript-key.js';

// Retain unchanged DOM, including disclosure state and text selections, during streaming.
export function createTranscriptRenderer() {
  let source, records = new Map(), pendingNode;
  const expanded = new Set();
  const isProcess = message => message.role === 'tool' || message.role === 'thought';
  // Quiet mode: a run of tool/thought rows that is still running shows only its last step (earlier ones fold into it).
  // A finished run folds away entirely behind one summary button.
  function labelMore(button, text, open, icon = true) {
    button.setAttribute('aria-expanded', String(open));
    if (!icon) { button.replaceChildren(document.createTextNode(text)); return; }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('lucide'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '/icons.svg#chevron-right'); svg.append(use);
    button.replaceChildren(svg, document.createTextNode(text));
  }
  // The assistant text right after a run hosts the finished-run bubble at its end. Expanding the run places its steps below that text.
  // Without such text, the bubble stands alone after the run and its steps follow the bubble.
  function trailHost(next) {
    if (!next?.classList.contains('message') || !next.classList.contains('assistant')) return null;
    const bubble = next.querySelector(':scope > .message-bubble');
    if (!bubble) return null;
    const tail = [...bubble.children].filter(el => !el.matches('.turn-credits')).at(-1);
    return tail?.tagName === 'P' ? tail : bubble;
  }
  function foldRuns(messages, start, quiet, busy) {
    const box = lastArgs[0];
    box.querySelectorAll('.quiet-summary').forEach(node => node.remove());
    const keyOf = transcriptKey;
    const nodeAt = index => index < messages.length ? records.get(keyOf(messages[index], index))?.node : undefined;
    // Re-establishes message order, so DOM moves made by earlier renders or clicks cannot leave steps out of place.
    // Steps of an expanded finished run wait until the assistant text that hosts its bubble has been placed.
    const deferred = new Map();
    let previous = null;
    const place = node => {
      if (!node) return;
      if (node.previousSibling !== previous || node.parentNode !== box) box.insertBefore(node, previous ? previous.nextSibling : box.firstChild);
      previous = node;
    };
    for (let index = start; index < messages.length;) {
      if (!isProcess(messages[index])) {
        place(nodeAt(index));
        deferred.get(index)?.forEach(place);
        index++; continue;
      }
      let end = index;
      while (end + 1 < messages.length && isProcess(messages[end + 1])) end++;
      const nodes = [];
      for (let i = index; i <= end; i++) nodes.push(nodeAt(i));
      const runKey = keyOf(messages[index], index), open = expanded.has(runKey);
      const live = busy && end === messages.length - 1, finished = quiet && !live, folded = quiet && live && end > index;
      if (finished && nodes.every(node => node?.parentNode === box)) {
        const summary = document.createElement('button');
        summary.type = 'button'; summary.className = 'quiet-more quiet-summary quiet-count'; summary.dataset.run = runKey;
        labelMore(summary, `+${nodes.length} 步`, open, false);
        summary.setAttribute('aria-label', `展开 ${nodes.length} 步`);
        const host = trailHost(nodeAt(end + 1));
        if (host) {
          host.append(summary);
          if (open) deferred.set(end + 1, nodes); else nodes.forEach(place);
        } else if (open) { place(summary); nodes.forEach(place); }
        else { nodes.forEach(place); place(summary); }
      } else nodes.forEach(place);
      nodes.forEach((node, i) => {
        if (!node) return;
        const last = i === nodes.length - 1;
        node.classList.toggle('quiet-hidden', (finished || folded) && !open && (finished || !last));
        node.classList.toggle('quiet-rep', folded && last);
        let more = node.querySelector(':scope > summary > .quiet-more');
        if (folded && last) {
          if (!more) {
            more = document.createElement('button'); more.type = 'button'; more.className = 'quiet-more';
            node.querySelector(':scope > summary').append(more);
          }
          more.dataset.run = runKey;
          labelMore(more, `+${nodes.length - 1} 步`, open, false);
          more.setAttribute('aria-label', `展开前 ${nodes.length - 1} 步`);
        } else more?.remove();
      });
      index = end + 1;
    }
  }
  let lastArgs;
  return (box, messages, start, { busy = false, pending = '', owner = messages, quiet = false } = {}) => {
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
    if (source !== owner) { source = owner; records.clear(); expanded.clear(); pendingNode = null; box.replaceChildren(); }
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
      const key = transcriptKey(message, index);
      const values = [message.role, message.text, message.title, message.status, message.input, message.output, message.error, message.final, message.credits, message.creditsEstimated, message.tokenRate, message.outputTokens, message.outputTokensEstimated, busy && index === messages.length - 1];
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
      if (box.lastChild !== pendingNode.node) box.append(pendingNode.node);
    }
  };
}
