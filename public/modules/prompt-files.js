import { initPromptFilePreview } from './prompt-file-preview.js';
import { sessionImageResize } from '../../shared/policies/settings.js';
import { $, toast } from './ui.js';
import { api } from './api.js';
import { bindUserInputFiles } from './user-input.js';

// Atomic chips serialize to ordinary tokens for drafts, queues and session persistence.
export function initPromptFiles({ selected, ensureSession, insertAttachment, replaceAttachment, imageResizeEnabled = sessionImageResize }) {
  const input = $('#prompt-input'), wrap = $('.composer-input');
  initPromptFilePreview({ input, selected });
  const menu = document.createElement('div'); menu.className = 'file-search hidden'; menu.setAttribute('role','listbox'); wrap.append(menu);
  let anchor = 0, end = 0, candidates = [], active = 0, ticket = 0, timer, searchContext;
  bindUserInputFiles({ input, wrap, selected, ensureSession, replaceAttachment, imageResizeEnabled });
  function close() { ++ticket; menu.classList.add('hidden'); candidates=[]; }
  async function choose(index) {
    const file = candidates[index], item = selected();
    if (!file || !item) return;
    if (searchContext !== `${item.id}:${item.sessionId}`) return close();
    const target = {
      profileId: item.id, sessionId: item.sessionId,
      before: input.value, start: anchor, stop: end,
    };
    close();
    try {
      const endpoint = `/api/instances/${target.profileId}/files?sessionId=${encodeURIComponent(target.sessionId)}`;
      const result = await api(endpoint, 'POST', { path: file });
      insertAttachment(target, result.token);
    } catch (error) {
      toast(error);
    }
  }
  function paint() {
    menu.replaceChildren();
    candidates.forEach((file,i) => {const row=document.createElement('button'); row.type='button'; row.setAttribute('role','option'); row.setAttribute('aria-selected',String(i===active)); row.append(Object.assign(document.createElement('span'),{textContent:file})); row.title=file; row.onpointerdown=e=>{e.preventDefault(); void choose(i);}; menu.append(row);});
    if(!candidates.length) {const empty=document.createElement('span'); empty.textContent='未找到文件'; menu.append(empty);}
    menu.classList.remove('hidden'); menu.children[active]?.scrollIntoView({block:'nearest'});
  }
  input.addEventListener('input',event => {
    clearTimeout(timer);
    if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') return close(); const m=input.value.slice(0,input.selectionStart).match(/(?:^| )@([^\n@⟦⟧]*)$/);
    if(!m) return close();
    const item=selected(); if(!item?.sessionId) return close();
    searchContext=`${item.id}:${item.sessionId}`;
    anchor=input.selectionStart-m[1].length-1; end=input.selectionStart;
    const request=++ticket, sid=item.sessionId;
    timer=setTimeout(async()=>{try { const r=await api(`/api/instances/${item.id}/files?sessionId=${encodeURIComponent(sid)}&q=${encodeURIComponent(m[1])}`); if(request!==ticket || selected()?.id!==item.id || selected()?.sessionId!==sid) return; candidates=r.files; active=0; paint(); } catch(error) {if(request===ticket) {close();toast(error);}}},140);
  });
  input.addEventListener('keydown',e => {
    if(menu.classList.contains('hidden') || e.isComposing) return;
    if(['ArrowDown','ArrowUp','Enter','Tab','Escape'].includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if(e.key==='Escape') close();
      else if(e.key==='Enter'||e.key==='Tab') void choose(active);
      else {active=(active+(e.key==='ArrowDown'?1:-1)+candidates.length)%Math.max(1,candidates.length);paint();}
    }
  },true);
  input.addEventListener('blur',close);
}
