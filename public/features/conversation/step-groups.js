import { transcriptKey } from './transcript-key.js';
import { isProcess } from './transcript-window.js';

// Quiet mode: a run of tool/thought rows that is still running shows only its last step (earlier ones fold into it).
// A finished run folds away entirely behind one summary button. quiet === 'hide' drops both: only the conversation
// remains, and the live status row still tells what is running.
function labelMore(button, text, open, icon = true) {
  if (button.dataset.label === text && button.getAttribute('aria-expanded') === String(open)) return;
  button.dataset.label = text;
  button.setAttribute('aria-expanded', String(open));
  // Keep the arrow, so it turns instead of being swapped.
  const existing = button.querySelector('.disclosure-label');
  if (icon && existing) { existing.textContent = text; return; }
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
// Bind only the controls we create. The host can be reused by another renderer.
export function createStepGroups() {
  let current;
  const summaries = new Map();
  function toggle(event) {
    event.preventDefault();
    const key = event.currentTarget.dataset.run;
    const { expanded } = current;
    if (!expanded.delete(key)) expanded.add(key);
    renderStepGroups(current, summaries, toggle);
  }
  return next => {
    if (current?.expanded !== next.expanded || current?.box !== next.box) summaries.clear();
    current = next;
    renderStepGroups(current, summaries, toggle);
  };
}

function renderStepGroups({ box, messages, start, quiet, busy, records, expanded }, summaries, toggle) {
  const visibleSummaries = new Set();
  const nodeAt = index => index < messages.length ? records.get(transcriptKey(messages[index], index))?.node : undefined;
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
    const hide = quiet === 'hide', runKey = transcriptKey(messages[index], index), open = !hide && expanded.has(runKey);
    const live = busy && end === messages.length - 1, finished = quiet && !hide && !live, folded = quiet && !hide && live && end > index;
    if (finished) {
      let summary = summaries.get(runKey);
      if (!summary) {
        summary = document.createElement('button');
        summary.type = 'button'; summary.className = 'quiet-more quiet-summary transcript-disclosure'; summary.dataset.run = runKey;
        summary.onclick = toggle;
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
          more.onclick = toggle;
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
