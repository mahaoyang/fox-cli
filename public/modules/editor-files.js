import { sessionImageResize } from '../../shared/policies/settings.js';
import { resizeInlineImage } from './image-resize.js';
import { toast } from './ui.js';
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

// Shared file transfer for text editors; callers own draft insertion and lifecycle.
export function initEditorFiles({ input, wrap, selected, ensureSession, insertAttachment, imageResizeEnabled = sessionImageResize }) {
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
}
