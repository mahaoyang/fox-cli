import { backgroundPrefix, parseBackground } from '../../shared/policies/background-request.js';
import { userInputStatus } from './user-input.js';
import { createPromptUndo } from '../features/composer/prompt-undo.js';
import { createPromptDocument } from '../features/composer/prompt-document.js';
import { createAnnotationProjection } from '../features/composer/annotation-projection.js';
import { createPromptLayout } from '../features/composer/prompt-layout.js';
import { renderAttachment } from './attachment-view.js';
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
  const backgroundButton = document.querySelector('#background-request');
  function paintBackground(text) {
    const task = parseBackground(text);
    backgroundButton?.setAttribute('aria-pressed', String(Boolean(task)));
    if (!globalThis.CSS?.highlights) return;
    CSS.highlights.delete('fox-task-label');
    CSS.highlights.delete('fox-task-body');
    if (!task) return;
    const start = text.length - text.trimStart().length;
    const from = start + backgroundPrefix.length;
    const to = from + task.body.length;
    if (to <= from) return;
    function range(a, b) {
      const span = document.createRange();
      span.setStart(...point(a));
      span.setEnd(...point(b));
      return span;
    }
    CSS.highlights.set('fox-task-body', new Highlight(range(from, to)));
  }
  function updateEmptyState() {
    const text = value();
    input.classList.toggle('is-empty', !text && !projection.present);
    input.dataset.inputStatus = userInputStatus(text);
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
    el.title = '后台执行任务（填完后将光标移到右侧继续输入普通内容）';
    el.innerHTML = '<span class="bg-task-bracket">「</span><span class="bg-task-label">后台执行 · </span>';
    return el;
  }
  function makeBackgroundClose(isEmpty) {
    const el = document.createElement('span');
    el.className = isEmpty ? 'bg-task-close is-empty' : 'bg-task-close';
    el.contentEditable = 'false';
    el.dataset.token = '】';
    el.setAttribute('aria-hidden', 'true');
    if (isEmpty) el.dataset.placeholder = '输入后台任务';
    el.textContent = '」';
    return el;
  }
  function render(text, caret) {
    const nodes = [];
    const task = parseBackground(text);
    if (task && text[task.end - 1] === '】') {
      const start = text.length - text.trimStart().length;
      const from = start + backgroundPrefix.length;
      const to = task.end - 1;
      const isEmpty = !task.body;
      if (start > 0) nodes.push(document.createTextNode(text.slice(0, start)));
      nodes.push(makeBackgroundOpen(isEmpty));
      appendInlineNodes(nodes, text.slice(from, to));
      nodes.push(makeBackgroundClose(isEmpty));
      const tail = text.slice(task.end);
      if (tail) appendInlineNodes(nodes, tail);
      else nodes.push(document.createTextNode(''));
    } else {
      appendInlineNodes(nodes, text);
    }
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
  let disabled = false, composing = false;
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
  input.setSelectionRange=setSelection;
  input.setRangeText=(text,start=selection()[0],end=selection()[1],mode='end')=>{
    rememberSelection();
    const before=value(); render(before.slice(0,start)+text+before.slice(end),mode==='select'?[start,start+text.length]:[start+text.length,start+text.length]);
  };
  input.addEventListener('keydown', e => {
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const text = value();
    const task = parseBackground(text);
    if (!task || text[task.end - 1] !== '】') return;
    const openStart = text.length - text.trimStart().length;
    const from = openStart + backgroundPrefix.length;
    const to = task.end - 1;
    const [selStart, selEnd] = selection();
    if (selStart !== selEnd) return;

    if (e.key === 'ArrowRight' && selStart === to) {
      e.preventDefault();
      setSelection(task.end, task.end);
      return;
    }
    // Inside the block: cannot delete the outer 「后台执行 · ...」 shell.
    if (e.key === 'Backspace' && selStart === from) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Delete' && selStart === to) {
      e.preventDefault();
      return;
    }
    // Outside the block: Backspace after 」 or Delete before 「 removes the whole block.
    if ((e.key === 'Backspace' && selStart === task.end) || (e.key === 'Delete' && selStart === openStart)) {
      e.preventDefault();
      rememberSelection();
      const next = text.slice(0, openStart) + text.slice(task.end);
      render(next, [openStart, openStart]);
      history.record(next, [openStart, openStart], annotationItems);
      changed('deleteContentBackward');
    }
  });
  input.addEventListener('input',e=>{
    projection.restore();
    updateEmptyState();
    if(composing || e.isComposing) return;
    // A programmatic draft update must not move selection out of another editor.
    const text=value(), caret=selection();
    // Keep native DOM positions around projected cards while typing.
    if (!projection.present) render(text,document.activeElement === input ? caret : null);
    history.record(text, caret, annotationItems);
  });
  input.addEventListener('compositionstart',()=>{composing=true;rememberSelection();input.classList.remove('is-empty');});
  input.addEventListener('compositionend',()=>{
    composing=false;
    const text=value(), caret=selection();
    updateEmptyState();
    history.record(text, caret, annotationItems);
  });
  function changed(type) {input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:type || 'insertText'}));}
  input.addEventListener('beforeinput',e=>{
    if(composing || e.isComposing) return;
    if(e.inputType==='historyUndo'||e.inputType==='historyRedo') {e.preventDefault();undo(e.inputType==='historyRedo');return;}
    if (projection.deleteSelection(e)) { changed(); return; }
    rememberSelection();
    const text=value(); let [start,end]=selection();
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
    e.preventDefault();input.setRangeText(readPromptClipboard(e.clipboardData));changed('insertFromPaste');
  });
  // Leave candidate navigation and confirmation to the IME, including legacy Process keys.
  input.addEventListener('keydown', e => {
    if (composing || e.isComposing || e.keyCode === 229) e.stopImmediatePropagation();
  }, true);
  input.addEventListener('keydown',e=>{if(!e.isComposing && (e.ctrlKey||e.metaKey) && ['z','y'].includes(e.key.toLowerCase())) {e.preventDefault();undo(e.key.toLowerCase()==='y'||e.shiftKey);}},true);
  input.addEventListener('copy',e=>{const [a,b]=selection();if(a!==b){e.preventDefault();writePromptClipboard(e.clipboardData,value().slice(a,b));}});
  input.addEventListener('cut',e=>{const [a,b]=selection();if(a!==b){e.preventDefault();writePromptClipboard(e.clipboardData,value().slice(a,b));input.setRangeText('',a,b);changed();}});
  render(old.value || ''); history.reset(old.value || ''); return input;
}
