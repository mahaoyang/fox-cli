import { backgroundPrefix, parseBackgrounds } from '../../../shared/policies/background-request.js';
import { userInputStatus } from './user-input.js';
import { createPromptUndo } from './prompt-undo.js';
import { createPromptDocument } from './prompt-document.js';
import { createAnnotationProjection } from './annotation-projection.js';
import { createPromptLayout } from './prompt-layout.js';
import { renderAttachment } from './attachment-view.js';
import { typedPath } from '../../../shared/policies/local-paths.js';
import { readPromptClipboard, writePromptClipboard } from './prompt-clipboard.js';

// Keep persisted drafts as tokens while exposing atomic inline attachments to the editor.
const pattern = /⟦[^⟧\n]+⟧/g;

export function initPromptEditor(old = document.querySelector('#prompt-input')) {
  const input = document.createElement('div');
  input.id = old.id; input.className = 'prompt-editor'; input.contentEditable = 'true';
  input.setAttribute('role','textbox'); input.setAttribute('aria-multiline','true'); input.setAttribute('aria-label','输入消息'); input.spellcheck = false;
  old.replaceWith(input);
  const layout = createPromptLayout(input);
  const { value, selection, setSelection, point } = createPromptDocument(input);
  const projection = createAnnotationProjection(input);
  // Paint ranges without adding DOM boundaries to the editable text or IME.
  function paintBackground(text) {
    if (!globalThis.CSS?.highlights) return;
    CSS.highlights.delete('fox-task-body');
    const ranges = [];
    for (const task of parseBackgrounds(text)) {
      if (!task.closed || task.to <= task.from) continue;
      const span = document.createRange();
      span.setStart(...point(task.from));
      span.setEnd(...point(task.to));
      ranges.push(span);
    }
    if (ranges.length) CSS.highlights.set('fox-task-body', new Highlight(...ranges));
  }
  function syncBackgroundEmptyState() {
    const sel = composing ? window.getSelection() : null;
    const children = [...input.childNodes];
    const anchorIndex = !sel?.rangeCount ? -1
      : sel.anchorNode === input ? sel.anchorOffset
      : children.findIndex(child => child === sel.anchorNode || child.contains?.(sel.anchorNode));
    let open = null, openIndex = -1, hasBody = false;
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.nodeType === 1 && node.classList.contains('bg-task-open')) {
        open = node;
        openIndex = i;
        hasBody = false;
      } else if (node.nodeType === 1 && node.classList.contains('bg-task-close')) {
        const composingHere = Boolean(
          sel?.rangeCount && (
            sel.anchorNode === input
              ? anchorIndex > openIndex && anchorIndex <= i
              : anchorIndex > openIndex && anchorIndex < i
          )
        );
        const isEmpty = !hasBody && !composingHere;
        open?.classList.toggle('is-empty', isEmpty);
        node.classList.toggle('is-empty', isEmpty);
        if (isEmpty) node.dataset.placeholder = '输入后台任务';
        else delete node.dataset.placeholder;
        open = null;
      } else if (open) {
        if (node.nodeType === 3 ? node.data.length > 0 : !(node.dataset?.annotationProjection || node.dataset?.editorEnd)) {
          hasBody = true;
        }
      }
    }
  }
  function updateEmptyState() {
    const text = value();
    input.classList.toggle('is-empty', !text && !projection.present);
    input.dataset.inputStatus = userInputStatus(text);
    syncBackgroundEmptyState();
    paintBackground(text);
  }
  let annotationItems = [], annotationScope, restoreAnnotations, retainAnnotations, restoring = false;
  input.setAnnotationCards = (nodes, binding) => {
    if (binding) {
      const switched = annotationScope !== binding.scope;
      const sameBlocks = JSON.stringify(annotationItems) === JSON.stringify(binding.ids);
      if (switched) retainAnnotations?.([]);
      annotationScope = binding.scope;
      annotationItems = [...binding.ids];
      retainAnnotations = binding.retain;
      restoreAnnotations = binding.restore;
      if (switched || binding.consumed) history.reset(value(), annotationItems);
      else if (!restoring && !sameBlocks) history.record(value(), selection(), annotationItems);
    }
    projection.replace(nodes);
    updateEmptyState();
  };
  function appendInlineNodes(nodes, segment) {
    let end = 0;
    for (const m of segment.matchAll(pattern)) {
      if (m.index > end) nodes.push(document.createTextNode(segment.slice(end, m.index)));
      const template = document.createElement('template');
      template.innerHTML = renderAttachment(m[0]);
      nodes.push(template.content.firstElementChild);
      end = m.index + m[0].length;
    }
    if (end < segment.length) nodes.push(document.createTextNode(segment.slice(end)));
  }
  function makeBackgroundOpen(isEmpty) {
    const el = document.createElement('span');
    el.className = isEmpty ? 'bg-task-open is-empty' : 'bg-task-open';
    el.contentEditable = 'false';
    el.dataset.token = backgroundPrefix;
    el.title = '后台任务';
    el.innerHTML = '<svg class="lucide" aria-hidden="true"><use href="/icons.svg#layers"></use></svg>';
    return el;
  }
  function makeBackgroundClose(isEmpty) {
    const el = document.createElement('span');
    el.className = isEmpty ? 'bg-task-close is-empty' : 'bg-task-close';
    el.contentEditable = 'false';
    el.dataset.token = '】';
    el.setAttribute('aria-hidden', 'true');
    if (isEmpty) el.dataset.placeholder = '输入后台任务';
    return el;
  }
  function render(text, caret) {
    const nodes = [];
    const tasks = parseBackgrounds(text).filter(task => task.closed);
    let cursor = 0;
    for (const task of tasks) {
      if (task.start > cursor) appendInlineNodes(nodes, text.slice(cursor, task.start));
      const isEmpty = !task.body;
      nodes.push(makeBackgroundOpen(isEmpty));
      appendInlineNodes(nodes, text.slice(task.from, task.to));
      nodes.push(makeBackgroundClose(isEmpty));
      cursor = task.end;
    }
    const tail = text.slice(cursor);
    if (tail) appendInlineNodes(nodes, tail);
    else if (tasks.length) nodes.push(document.createTextNode(''));
    if (text.endsWith('\n')) {
      const br = document.createElement('br');
      br.dataset.editorEnd = 'true';
      nodes.push(br);
    }
    input.replaceChildren(...nodes, ...projection.nodes);
    updateEmptyState();
    if (caret) {
      setSelection(...caret);
      layout.revealCaret(text, caret);
    }
  }
  let disabled = false, composing = false, composingOrigin = null;
  const history = createPromptUndo(ids => retainAnnotations?.(ids));
  // Moving the caret updates the current snapshot without creating an edit.
  function rememberSelection() {
    history.rememberSelection(value(), selection());
  }
  function undo(redo) {
    // Capture pending DOM edits (including the final IME commit) before leaving them.
    history.record(value(), selection(), annotationItems);
    const entry = history.move(redo);
    if (!entry) return;
    restoring = true;
    try {
      restoreAnnotations?.(entry.annotations);
      render(entry.text, entry.caret);
    } finally { restoring = false; }
    changed(redo ? 'historyRedo' : 'historyUndo');
  }
  Object.defineProperties(input,{
    composing:{get:()=>composing},
    value:{get:value,set:text=>{text=String(text ?? '');if(text===value()) return;render(text);history.reset(text, annotationItems);input.dispatchEvent(new Event('promptchange'));}},
    selectionStart:{get:()=>selection()[0]}, selectionEnd:{get:()=>selection()[1]},
    disabled:{get:()=>disabled,set:v=>{v=!!v;if(v===disabled) return;disabled=v;input.contentEditable=String(!disabled);input.setAttribute('aria-disabled',String(disabled));}}
  });
  input.settleAttachment = (token, replacement) => {
    history.settleAttachment(token, replacement);
    const matches = [...input.querySelectorAll('.prompt-file')].filter(node => node.dataset.token === token);
    if (!matches.length) return false;
    // Keep the native IME text node and selection alive during composition.
    const template = document.createElement('template');
    template.innerHTML = renderAttachment(replacement);
    // Replacing the chip collapses a DOM range immediately after it to its left.
    const saved = !composing && document.activeElement === input ? selection() : null;
    const before = saved && value();
    for (const node of matches) node.replaceWith(template.content.firstElementChild.cloneNode(true));
    if (saved) {
      const adjust = pos => pos + (before.slice(0, pos).split(token).length - 1) * (replacement.length - token.length);
      setSelection(...saved.map(adjust));
    }
    updateEmptyState();
    return true;
  };
  input.setSelectionRange=setSelection;
  input.setRangeText=(text,start=selection()[0],end=selection()[1],mode='end')=>{
    rememberSelection();
    const before=value(); render(before.slice(0,start)+text+before.slice(end),mode==='select'?[start,start+text.length]:[start+text.length,start+text.length]);
  };
  input.addEventListener('mousedown', e => {
    if (disabled || composing || e.button !== 0 || e.shiftKey) return;
    const openEl = e.target.closest?.('.bg-task-open');
    const closeEl = e.target.closest?.('.bg-task-close');
    if (!openEl && !closeEl) return;
    const children = [...input.childNodes];
    const targetEl = openEl || closeEl;
    const nodeIndex = children.indexOf(targetEl);
    if (nodeIndex < 0) return;
    // Only the outer edge of either rounded end puts the caret outside the task.
    const box = targetEl.getBoundingClientRect();
    const outside = openEl ? e.clientX <= box.left + 6 : e.clientX >= box.right - 5;
    const childOffset = nodeIndex + Number(openEl ? !outside : outside);
    e.preventDefault();
    input.focus();
    const range = document.createRange();
    range.setStart(input, childOffset);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const [pos] = selection();
    setSelection(pos, pos);
    rememberSelection();
  });
  input.addEventListener('keydown', e => {
    if (!['ArrowRight', 'Backspace', 'Delete'].includes(e.key)) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const text = value();
    const tasks = parseBackgrounds(text).filter(task => task.closed);
    if (!tasks.length) return;
    const [selStart, selEnd] = selection();
    if (selStart !== selEnd) return;

    for (const task of tasks) {
      if (e.key === 'ArrowRight' && selStart === task.to) {
        e.preventDefault();
        setSelection(task.end, task.end);
        return;
      }
      // Inside a block: cannot delete the outer 「后台执行 · ...」 shell.
      if (e.key === 'Backspace' && selStart === task.from) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Delete' && selStart === task.to) {
        e.preventDefault();
        return;
      }
      // Outside a block: Backspace after 」 or Delete before 「 removes the whole block.
      if ((e.key === 'Backspace' && selStart === task.end) || (e.key === 'Delete' && selStart === task.start)) {
        e.preventDefault();
        rememberSelection();
        const next = text.slice(0, task.start) + text.slice(task.end);
        render(next, [task.start, task.start]);
        history.record(next, [task.start, task.start], annotationItems);
        changed(e.key === 'Delete' ? 'deleteContentForward' : 'deleteContentBackward');
        return;
      }
    }
  });
  input.addEventListener('input',e=>{
    projection.restore();
    updateEmptyState();
    if(composing || e.isComposing) return;
    // A programmatic draft update must not move selection out of another editor.
    let text=value(), caret=selection();
    if (e.inputType === 'insertText' && e.data === ' ' && !projection.present && caret[0] === caret[1]) {
      const found = typedPath(text.slice(0, caret[0] - 1));
      if (found) {
        // The typed text stays one undo step away.
        history.record(text, caret, annotationItems);
        const start = caret[0] - 1 - found.path.length;
        text = text.slice(0, start) + found.token + text.slice(caret[0] - 1);
        caret = [start + found.token.length + 1, start + found.token.length + 1];
      }
    }
    // Keep native DOM positions around projected cards while typing.
    if (!projection.present) render(text,document.activeElement === input ? caret : null);
    history.record(text, caret, annotationItems);
  });
  input.addEventListener('compositionstart',()=>{
    composing=true;
    composingOrigin={text:value(),caret:selection()};
    rememberSelection();
    input.classList.remove('is-empty');
    syncBackgroundEmptyState();
  });
  input.addEventListener('compositionend',()=>{
    composing=false;
    const origin=composingOrigin;
    composingOrigin=null;
    const text=value(), caret=selection();
    const sel=window.getSelection();
    const anchorEl=sel?.anchorNode?.nodeType===1 ? sel.anchorNode : sel?.anchorNode?.parentElement;
    const stuckInShell=Boolean(anchorEl?.closest?.('[contenteditable="false"]'));
    if (!projection.present && parseBackgrounds(text).filter(task => task.closed).length !== input.querySelectorAll('.bg-task-open').length) {
      render(text, document.activeElement === input ? caret : null);
    } else {
      updateEmptyState();
      if (document.activeElement === input) {
        if (origin && text === origin.text) setSelection(...origin.caret);
        else if (stuckInShell) setSelection(...caret);
      }
    }
    history.record(text, selection(), annotationItems);
  });
  function changed(type) {input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:type || 'insertText'}));}
  // A selection may replace a task body or whole tasks, never half a shell.
  function splitsTask(text, start, end) {
    return start !== end && parseBackgrounds(text).some(task => task.closed &&
      start < task.end && end > task.start &&
      !(start >= task.from && end <= task.to) &&
      !(start <= task.start && end >= task.end));
  }
  input.addEventListener('beforeinput',e=>{
    if(composing || e.isComposing) return;
    if(e.inputType==='historyUndo'||e.inputType==='historyRedo') {e.preventDefault();undo(e.inputType==='historyRedo');return;}
    if (projection.deleteSelection(e)) { changed(); return; }
    rememberSelection();
    const text=value(); let [start,end]=selection();
    if (splitsTask(text, start, end)) { e.preventDefault(); return; }
    if(e.inputType.startsWith('delete')) {
      for(const m of text.matchAll(pattern)) {
        const a=m.index,b=a+m[0].length;
        if(start===end ? (e.inputType.includes('Backward') ? start>a && start<=b : start>=a && start<b) : start<b && end>a) {start=Math.min(start,a);end=Math.max(end,b);}
      }
      if(start!==end) {e.preventDefault();input.setRangeText('',start,end);changed();}
    } else if(e.inputType==='insertParagraph'||e.inputType==='insertLineBreak') {e.preventDefault();input.setRangeText('\n',start,end);changed();}
  });
  input.addEventListener('paste',e=>{
    if(e.clipboardData.files.length) return;
    e.preventDefault();
    const [start, end] = selection();
    if (splitsTask(value(), start, end)) return;
    input.setRangeText(readPromptClipboard(e.clipboardData), start, end);
    changed('insertFromPaste');
  });
  // Leave candidate navigation and confirmation to the IME, including legacy Process keys.
  input.addEventListener('keydown', e => {
    if (composing || e.isComposing || e.keyCode === 229) e.stopImmediatePropagation();
  }, true);
  input.addEventListener('keydown',e=>{if(!e.isComposing && (e.ctrlKey||e.metaKey) && ['z','y'].includes(e.key.toLowerCase())) {e.preventDefault();undo(e.key.toLowerCase()==='y'||e.shiftKey);}},true);
  input.addEventListener('copy',e=>{const [a,b]=selection();if(a!==b){e.preventDefault();writePromptClipboard(e.clipboardData,value().slice(a,b));}});
  input.addEventListener('cut', e => {
    let [start, end] = selection();
    if (start === end) return;
    e.preventDefault();
    const text = value();
    // Dragging across a non-selectable bracket can include it in the DOM range.
    const task = parseBackgrounds(text).find(t => t.closed && start >= t.start && end <= t.end
      && start < t.to && end > t.from && (start > t.start || end < t.end));
    if (task) {
      start = Math.max(start, task.from);
      end = Math.min(end, task.to);
    }
    if (start >= end || splitsTask(text, start, end)) return;
    writePromptClipboard(e.clipboardData, text.slice(start, end));
    input.setRangeText('', start, end);
    changed('deleteByCut');
  });
  render(old.value || ''); history.reset(old.value || ''); return input;
}
