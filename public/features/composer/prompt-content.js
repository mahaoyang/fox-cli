import { inlineTokenPattern } from '../../../shared/contracts/attachment.js';
import { backgroundPrefix, parseBackgrounds } from '../../../shared/policies/background-request.js';
import { renderAttachment } from './attachment-view.js';

const closedTasks = text => parseBackgrounds(text).filter(task => task.closed);

export function attachmentNode(token) {
  const template = document.createElement('template');
  template.innerHTML = renderAttachment(token);
  return template.content.firstElementChild;
}

function* attachments(text, start, end) {
  for (const match of text.slice(start, end).matchAll(inlineTokenPattern)) {
    yield { start: start + match.index, token: match[0] };
  }
}

// Rendering and validation must agree on which characters are atomic.
function* inlineTokens(text) {
  let cursor = 0;
  for (const task of closedTasks(text)) {
    yield* attachments(text, cursor, task.start);
    yield { start: task.start, token: backgroundPrefix };
    yield* attachments(text, task.from, task.to);
    yield { start: task.to, token: '】' };
    cursor = task.end;
  }
  yield* attachments(text, cursor, text.length);
}

export function needsPromptRender(input, { text, tokens }) {
  if (Boolean(input.querySelector('[data-editor-end]')) !== text.endsWith('\n')) return true;
  let index = 0;
  for (const { start, token } of inlineTokens(text)) {
    const current = tokens[index++];
    if (current?.start !== start || current.node.dataset.token !== token) return true;
    if (current.node.previousSibling?.data?.endsWith('\n')) return true;
  }
  return index !== tokens.length;
}

function makeBackgroundOpen() {
  const el = document.createElement('span');
  el.className = 'bg-task-open';
  el.contentEditable = 'false';
  el.title = '后台任务';
  el.innerHTML = '<svg class="lucide" aria-hidden="true"><use href="/icons.svg#layers"></use></svg>';
  return el;
}

function makeBackgroundClose() {
  const el = document.createElement('span');
  el.className = 'bg-task-close';
  el.contentEditable = 'false';
  // A real inline box gives Chromium a navigation stop on each side.
  el.textContent = '\u2009';
  el.setAttribute('aria-hidden', 'true');
  return el;
}

export function promptNodes(text) {
  const nodes = [];
  let cursor = 0;
  for (const { start, token } of inlineTokens(text)) {
    if (start > cursor) nodes.push(document.createTextNode(text.slice(cursor, start)));
    // A line starting with a non-editable token needs a native caret position.
    if (text[start - 1] === '\n') {
      const slot = document.createElement('span');
      slot.className = 'prompt-line-start';
      nodes.push(slot);
    }
    const node = token === backgroundPrefix ? makeBackgroundOpen()
      : token === '】' ? makeBackgroundClose() : attachmentNode(token);
    node.dataset.token = token;
    nodes.push(node);
    cursor = start + token.length;
  }
  if (cursor < text.length) nodes.push(document.createTextNode(text.slice(cursor)));
  if (text.endsWith('\n')) {
    const br = document.createElement('br');
    br.dataset.editorEnd = 'true';
    nodes.push(br);
  }
  return nodes;
}

// Keep the browser's text nodes intact. The two inline controls already
// delimit the body, including while an IME owns the selection.
export function syncBackgroundPresentation(input, composing) {
  const registry = globalThis.CSS?.highlights;
  const name = 'fox-task-body';
  const highlight = registry?.get(name);
  // The main composer, queue and annotation editors share this registry.
  if (highlight) {
    for (const range of highlight) {
      if (range.collapsed || input.contains(range.startContainer)) highlight.delete(range);
    }
  }
  const selection = composing ? window.getSelection() : null;
  let open;
  const ranges = [];
  for (const node of input.querySelectorAll(':scope > .bg-task-open, :scope > .bg-task-close')) {
    if (node.classList.contains('bg-task-open')) {
      open = node;
      continue;
    }
    if (!open) continue;
    const body = document.createRange();
    body.setStartAfter(open);
    body.setEndBefore(node);
    const composingHere = selection?.rangeCount && body.isPointInRange(selection.anchorNode, selection.anchorOffset);
    let empty = !composingHere;
    for (let child = open.nextSibling; empty && child !== node; child = child.nextSibling) {
      empty = !child.textContent && !child.dataset?.token && child.nodeName !== 'BR';
    }
    open.classList.toggle('is-empty', empty);
    node.classList.toggle('is-empty', empty);
    if (empty) node.dataset.placeholder = '输入后台任务';
    else {
      delete node.dataset.placeholder;
      ranges.push(body);
    }
    open = null;
  }
  if (!registry) return;
  if (highlight) {
    for (const range of ranges) highlight.add(range);
    if (!highlight.size) registry.delete(name);
  } else if (ranges.length) registry.set(name, new Highlight(...ranges));
}
