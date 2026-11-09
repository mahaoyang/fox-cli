import { positionHoverCard } from './hover-cards.js';
import { sessionImageResize } from '../../shared/policies/settings.js';
import { resizeInlineImage } from './image-resize.js';
import { $, toast } from './ui.js';
import { api } from './api.js';
import { attachmentMode, PATH_FALLBACK_UPLOAD_BYTES } from '../../shared/policies/attachment-adapters/index.js';

function nativeFilePath(file) {
  try { return window.foxDesktop?.pathForFile(file) || file?.path || ''; }
  catch { return ''; }
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function uploadFile(endpoint, { file, nativePath }, provider, resizeEnabled) {
  const mode = attachmentMode(provider, { name: file.name, size: file.size, native: !!nativePath });
  if (nativePath && mode === 'path') return `⟦路径:${encodeURIComponent(nativePath)}⟧`;
  if (nativePath) {
    const reference = await api(endpoint, 'POST', { nativePath });
    if (reference.token) return reference.token;
  }
  if (mode === 'path' && file.size > PATH_FALLBACK_UPLOAD_BYTES) {
    throw new Error('无法获取原始本机路径；请在桌面版粘贴或拖入此文件，不会上传或复制');
  }
  const inlineFile = mode === 'image' ? await resizeInlineImage(file, provider, resizeEnabled) : file;
  const bytes = await inlineFile.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const cached = await api(endpoint, 'POST', { name: file.name, hash });
  if (cached.token) return cached.token;
  const data = await readBase64(inlineFile);
  const result = await api(endpoint, 'POST', { name: file.name, data, hash });
  return result.token;
}

// Atomic chips serialize to ordinary tokens for drafts, queues and session persistence.
export function initPromptFiles({ selected, ensureSession, insertAttachment, imageResizeEnabled = sessionImageResize }) {
  const input = $('#prompt-input'), wrap = $('.composer-input');
  const preview = document.createElement('div'); preview.className = 'hover-card file-preview hidden'; preview.setAttribute('role','tooltip'); document.body.append(preview);
  let hover = null, previewTimer, previewRequest = 0;
  function hidePreview() { clearTimeout(previewTimer); ++previewRequest; hover = null; preview.classList.add('hidden'); preview.replaceChildren(); }
  document.addEventListener('pointerover', event => {
    const chip = event.target.closest('.prompt-file'); if (!chip || chip === hover) return;
    hidePreview(); hover = chip;
    if (chip.dataset.kind === 'folder' || chip.dataset.token?.startsWith('⟦框图修改:')) return;
    const item = selected(), sid = item?.sessionId, context = `${item?.id}:${sid}`, request = ++previewRequest;
    if (!item?.sessionId) return;
    previewTimer = setTimeout(async () => {
      try {
        const data = await api(`/api/instances/${item.id}/files?sessionId=${encodeURIComponent(sid)}&preview=${encodeURIComponent(chip.dataset.token)}`);
        if (request !== previewRequest || !chip.isConnected || context !== `${selected()?.id}:${selected()?.sessionId}` || !['image','text'].includes(data.kind)) return;
        const header = document.createElement('div'); header.className = 'file-preview-header';
        const name = document.createElement('b'); name.textContent = data.name;
        const size = document.createElement('span'); size.textContent = data.size < 1024 ? `${data.size} B` : data.size < 1048576 ? `${(data.size / 1024).toFixed(1)} KB` : `${(data.size / 1048576).toFixed(1)} MB`;
        header.title = data.name;
        header.append(name,size);
        const path = document.createElement('div'); path.className = 'file-preview-path';
        const pathText = document.createElement('span'); pathText.textContent = data.path || chip.dataset.path || data.name;
        path.title = pathText.textContent; path.append(pathText);
        preview.replaceChildren(header, path);
        if (data.kind === 'image') {
          const img = document.createElement('img'); img.alt = data.name; img.src = `data:${data.mime};base64,${data.data}`;
          img.onerror = hidePreview; preview.append(img);
        } else {
          const text = document.createElement('pre'); text.textContent = data.text || '（空文件）'; preview.append(text);
          if(data.truncated) {const more=document.createElement('small');more.textContent='仅显示开头片段…';preview.append(more);}
        }
        preview.classList.remove('hidden');
        path.classList.toggle('is-overflowing', pathText.getBoundingClientRect().width > path.clientWidth);
        positionHoverCard(preview,chip);
      } catch { if (request === previewRequest) hidePreview(); }
    }, 260);
  });
  document.addEventListener('pointerout', event => {if(hover && !hover.contains(event.relatedTarget)) hidePreview();});
  input.addEventListener('promptchange',hidePreview); window.addEventListener('blur',hidePreview);
  input.addEventListener('input',hidePreview); input.addEventListener('blur',hidePreview);
  input.addEventListener('scroll',hidePreview); window.addEventListener('resize',hidePreview); document.addEventListener('scroll',hidePreview,true);
  const menu = document.createElement('div'); menu.className = 'file-search hidden'; menu.setAttribute('role','listbox'); wrap.append(menu);
  let anchor = 0, end = 0, candidates = [], active = 0, ticket = 0, timer, searchContext;
  function insert(token, start = input.selectionStart, stop = input.selectionEnd) {
    input.setRangeText(token,start,stop,'end'); input.dispatchEvent(new Event('input',{bubbles:true})); input.focus();
  }
  async function upload(files) {
    const start = input.selectionStart, stop = input.selectionEnd, before = input.value, item = selected();
    if (!item) return;
    // Existing drafts need file storage only, never an ACP connection or selection.
    let sid = item.sessionId;
    const capturedFiles = files.map(file => ({ file, nativePath: nativeFilePath(file) }));
    if (!sid) {
      if (!await ensureSession(item)) return;
      sid = item.sessionId;
    }
    const target = { profileId: item.id, sessionId: sid, before, start, stop }, tokens = [];
    const resizeEnabled = imageResizeEnabled(item);
    try {
      const endpoint = `/api/instances/${item.id}/files?sessionId=${encodeURIComponent(sid)}`;
      for (const file of capturedFiles) {
        tokens.push(await uploadFile(endpoint, file, item.provider, resizeEnabled));
      }
    } catch (error) {
      toast(error);
    } finally {
      if (tokens.length) insertAttachment(target, tokens.join(' '));
    }
  }
  input.addEventListener('paste',e => { const files=[...e.clipboardData.files]; if(files.length) {e.preventDefault(); void upload(files);} });
  wrap.addEventListener('dragover',e => {if(e.dataTransfer.types.includes('Files')) {e.preventDefault(); e.dataTransfer.dropEffect='copy';}});
  wrap.addEventListener('drop',e => {
    const transfer=e.dataTransfer;
    if (!transfer.files.length && ![...transfer.items].some(item=>item.kind==='file')) return;
    e.preventDefault(); e.stopPropagation();
    // Capture entries and native paths synchronously while the drag store is readable.
    const files=[], directories=[];
    for(const item of transfer.items) {
      if(item.kind!=='file') continue;
      const entry=item.webkitGetAsEntry?.(), file=item.getAsFile();
      if(entry?.isDirectory) {
        const path = nativeFilePath(file);
        if(path) directories.push(`⟦目录:${encodeURIComponent(path)}⟧`);
        else toast('浏览器无法获取目录完整路径，请在桌面版中拖入目录');
      } else if(file) files.push(file);
    }
    if(directories.length) insert(directories.join(' '));
    if(files.length) void upload(files);
  });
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
    candidates.forEach((file,i) => {const row=document.createElement('button'); row.type='button'; row.setAttribute('role','option'); row.setAttribute('aria-selected',String(i===active)); row.textContent=file; row.title=file; row.onpointerdown=e=>{e.preventDefault(); void choose(i);}; menu.append(row);});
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
