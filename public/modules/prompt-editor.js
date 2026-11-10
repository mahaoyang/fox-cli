import { createPromptLayout } from '../features/composer/prompt-layout.js';
// Keep persisted drafts as tokens while exposing atomic inline attachments to the editor.
const pattern = /⟦[^⟧\n]+⟧/g;
// Bound full-text undo snapshots; evict oldest first without truncating the draft.
const HISTORY_LIMIT = 100, HISTORY_BYTES = 2 * 1024 * 1024;
import { renderAttachment } from './attachment-view.js';
import { readPromptClipboard, writePromptClipboard } from './prompt-clipboard.js';
export function initPromptEditor() {
  const old = document.querySelector('#prompt-input'), input = document.createElement('div');
  input.id = old.id; input.className = 'prompt-editor'; input.contentEditable = 'true';
  input.setAttribute('role','textbox'); input.setAttribute('aria-multiline','true'); input.setAttribute('aria-label','输入消息'); input.spellcheck = false;
  old.replaceWith(input);
  const layout = createPromptLayout(input);
  const read = node => node.nodeType === 3 ? node.data : node.dataset?.annotationProjection ? '' : node.dataset?.token || (node.dataset?.editorEnd ? '' : node.nodeName === 'BR' ? '\n' : [...node.childNodes].map(read).join(''));
  const value = () => [...input.childNodes].map(read).join('');
  function offset(node, pos) {
    if (!input.contains(node) && node !== input) return value().length;
    const range = document.createRange(); range.setStart(input,0); range.setEnd(node,pos);
    return read(range.cloneContents()).length;
  }
  function selection() {
    const s = window.getSelection();
    if (!s.rangeCount || !input.contains(s.anchorNode) || !input.contains(s.focusNode)) return [value().length,value().length];
    const a = offset(s.anchorNode,s.anchorOffset), b = offset(s.focusNode,s.focusOffset); return [Math.min(a,b),Math.max(a,b)];
  }
  function point(pos) {
    let remain = Math.max(0,pos);
    for (const node of input.childNodes) {
      const n = read(node).length;
      if (remain <= n) {
        if (node.nodeType === 3) return [node,remain];
        const index = [...input.childNodes].indexOf(node); return [input,index+(remain > 0 ? 1 : 0)];
      }
      remain -= n;
    }
    return [input,input.childNodes.length];
  }
  function setSelection(start, end = start) {
    const range=document.createRange(); range.setStart(...point(start)); range.setEnd(...point(end));
    const s=window.getSelection(); s.removeAllRanges(); s.addRange(range);
  }
  let annotationNodes = [];
  input.setAnnotationCards = nodes => { annotationNodes.forEach(node => node.remove()); annotationNodes = nodes; input.append(...nodes); input.classList.toggle('is-empty', !value() && !nodes.length); };
  function render(text, caret) {
    const nodes=[]; let end=0;
    for (const m of text.matchAll(pattern)) {
      nodes.push(document.createTextNode(text.slice(end,m.index)));
      const template=document.createElement('template'); template.innerHTML=renderAttachment(m[0]);
      nodes.push(template.content.firstElementChild); end=m.index+m[0].length;
    }
    nodes.push(document.createTextNode(text.slice(end))); if(text.endsWith('\n')) {const br=document.createElement('br');br.dataset.editorEnd='true';nodes.push(br);}
    input.replaceChildren(...nodes, ...annotationNodes); input.classList.toggle('is-empty',!text && !annotationNodes.length);
    if(caret) {
      setSelection(...caret);
      layout.revealCaret(text, caret);
    }
  }
  let disabled=false, restoring=false, history=[], historyIndex=-1;
  function trimHistory() {
    let bytes=history.reduce((total,entry)=>total+entry.text.length*2,0);
    while(history.length>1 && (history.length>HISTORY_LIMIT || bytes>HISTORY_BYTES)) {
      bytes-=history.shift().text.length*2;
    }
    historyIndex=history.length-1;
  }
  function resetHistory(text) {history=[{text,caret:[text.length,text.length]}];historyIndex=0;}
  // Save the selection before each edit, including edits made through the textarea API.
  // Moving the caret does not create history, but determines where undo returns.
  function rememberSelection() {
    if (!restoring && history[historyIndex]?.text === value()) history[historyIndex].caret=selection();
  }
  function undo(redo) {
    const next=historyIndex+(redo?1:-1); if(next<0 || next>=history.length) return;
    historyIndex=next; restoring=true; render(history[next].text,history[next].caret); changed(redo?'historyRedo':'historyUndo'); restoring=false;
  }
  Object.defineProperties(input,{
    value:{get:value,set:text=>{text=String(text ?? '');if(text===value()) return;render(text);resetHistory(text);input.dispatchEvent(new Event('promptchange'));}},
    selectionStart:{get:()=>selection()[0]}, selectionEnd:{get:()=>selection()[1]},
    disabled:{get:()=>disabled,set:v=>{v=!!v;if(v===disabled) return;disabled=v;input.contentEditable=String(!disabled);input.setAttribute('aria-disabled',String(disabled));}}
  });
  input.setSelectionRange=setSelection;
  input.setRangeText=(text,start=selection()[0],end=selection()[1],mode='end')=>{
    rememberSelection();
    const before=value(); render(before.slice(0,start)+text+before.slice(end),mode==='select'?[start,start+text.length]:[start+text.length,start+text.length]);
  };
  input.addEventListener('input',e=>{
    for (const node of annotationNodes) if (!input.contains(node)) input.append(node);
    input.classList.toggle('is-empty', !value() && !annotationNodes.length);
    if(e.isComposing) return;
    // A programmatic draft update must not move selection out of another editor.
    const text=value(), caret=selection();
    // Keep native DOM positions around projected cards while typing.
    if (!annotationNodes.length) render(text,document.activeElement === input ? caret : null);
    if (!restoring && history[historyIndex]?.text !== text) {history.splice(historyIndex+1);history.push({text,caret});trimHistory();}
  });
  input.addEventListener('compositionstart',()=>{rememberSelection();input.classList.remove('is-empty');});
  input.addEventListener('compositionend',()=>{const caret=selection();if (!annotationNodes.length) render(value(),caret);});
  function changed(type) {input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:type || 'insertText'}));}
  input.addEventListener('beforeinput',e=>{
    if(e.isComposing) return;
    if(e.inputType==='historyUndo'||e.inputType==='historyRedo') {e.preventDefault();undo(e.inputType==='historyRedo');return;}
    if (e.inputType.startsWith('delete') && annotationNodes.length) {
      const selected = window.getSelection();
      if (selected.rangeCount) {
        const range = selected.getRangeAt(0);
        const backwards = e.inputType.includes('Backward');
        const cards = annotationNodes.filter(card => {
          if (!range.collapsed) return range.intersectsNode(card);
          const gap = document.createRange();
          try {
            if (backwards) { gap.setStartAfter(card); gap.setEnd(range.startContainer, range.startOffset); }
            else { gap.setStart(range.startContainer, range.startOffset); gap.setEndBefore(card); }
            return !gap.collapsed && !gap.toString() && !gap.cloneContents().querySelector('[data-annotation-projection]');
          } catch { return false; }
        });
        // An immediately adjacent card also has a collapsed gap.
        if (range.collapsed) {
          const node = range.startContainer, pos = range.startOffset;
          let adjacent = node.nodeType === 1 ? node.childNodes[pos + (backwards ? -1 : 0)] :
            (backwards && pos === 0 ? node.previousSibling : !backwards && pos === node.length ? node.nextSibling : null);
          if (annotationNodes.includes(adjacent) && !cards.includes(adjacent)) cards.push(adjacent);
        }
        if (cards.length) {
          e.preventDefault();
          if (!range.collapsed) range.deleteContents();
          for (const card of cards) card.querySelector('.annotation-remove')?.click();
          changed();
          return;
        }
      }
    }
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
  input.addEventListener('keydown',e=>{if(!e.isComposing && (e.ctrlKey||e.metaKey) && ['z','y'].includes(e.key.toLowerCase())) {e.preventDefault();undo(e.key.toLowerCase()==='y'||e.shiftKey);}},true);
  input.addEventListener('copy',e=>{const [a,b]=selection();if(a!==b){e.preventDefault();writePromptClipboard(e.clipboardData,value().slice(a,b));}});
  input.addEventListener('cut',e=>{const [a,b]=selection();if(a!==b){e.preventDefault();writePromptClipboard(e.clipboardData,value().slice(a,b));input.setRangeText('',a,b);changed();}});
  render(old.value || ''); resetHistory(old.value || ''); return input;
}
