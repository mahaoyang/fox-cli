import { agentExecution, currentAgentSession } from '../../shared/policies/agent-features.js';
import { sessionImageResize } from '../../shared/policies/settings.js';
import { resizeInlineImage } from './image-resize.js';
import { hasPendingAttachments, hasFailedAttachments, registerPendingUpload, resolvePendingAttachments } from './pending-attachments.js';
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

export function userInputStatus(text) {
  if (!text.trim()) return 'empty';
  if (hasFailedAttachments(text)) return 'failed';
  return hasPendingAttachments(text) ? 'waiting' : 'ready';
}

export function captureUserInput(value) {
  const text = String(value ?? '').trim();
  return {
    text,
    status: userInputStatus(text),
    async resolve() {
      const resolved = await resolvePendingAttachments(text);
      if (resolved.length > 200000) throw new Error('内容过长，请分批提交');
      return resolved;
    },
  };
}

// Shared file transfer for text editors; callers own draft insertion and lifecycle.
export function bindUserInputFiles({ input, wrap, selected, ensureSession, replaceAttachment, imageResizeEnabled = sessionImageResize }) {
  function insert(token, start = input.selectionStart, stop = input.selectionEnd) {
    input.setRangeText(token,start,stop,'end'); input.dispatchEvent(new Event('input',{bubbles:true})); input.focus();
  }
  function replaceToken(placeholder, replacement) {
    if (replaceAttachment) return replaceAttachment(placeholder, replacement);
    const current = input.value || '';
    const idx = current.indexOf(placeholder);
    if (idx < 0) return false;
    const focused = document.activeElement === input;
    const selStart = input.selectionStart, selEnd = input.selectionEnd;
    const delta = replacement.length - placeholder.length;
    const adjust = pos => pos <= idx ? pos : pos >= idx + placeholder.length ? pos + delta : idx + replacement.length;
    input.setRangeText(replacement, idx, idx + placeholder.length, 'end');
    if (focused && input.setSelectionRange) input.setSelectionRange(adjust(selStart), adjust(selEnd));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  async function upload(files) {
    const start = input.selectionStart, stop = input.selectionEnd, item = selected();
    if (!item || !files.length) return;
    const capturedFiles = files.map(file => ({ file, nativePath: nativeFilePath(file) }));
    const resizeEnabled = imageResizeEnabled(item);
    const { attachmentProvider } = agentExecution(item.provider, currentAgentSession(item));
    const initialTokens = [];
    const pendingJobs = [];
    for (const captured of capturedFiles) {
      const { file, nativePath } = captured;
      const mode = attachmentMode(attachmentProvider, { name: file.name, size: file.size, native: !!nativePath });
      if (nativePath && mode === 'path') {
        initialTokens.push(`⟦路径:${encodeURIComponent(nativePath)}⟧`);
        continue;
      }
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      const { token } = registerPendingUpload(file.name, promise);
      initialTokens.push(token);
      pendingJobs.push({ captured, placeholder: token, resolve, reject });
    }
    if (initialTokens.length) insert(initialTokens.join(' '), start, stop);
    if (!pendingJobs.length) return;

    // Existing drafts need file storage only, never an ACP connection or selection.
    let sid = item.sessionId;
    if (!sid) {
      if (!await ensureSession(item)) {
        const err = new Error('创建会话失败，附件未上传');
        for (const job of pendingJobs) {
          job.reject(err);
          replaceToken(job.placeholder, job.placeholder.replace('⟦上传中:', '⟦上传失败:'));
        }
        return;
      }
      sid = item.sessionId;
    }
    const endpoint = `/api/instances/${item.id}/files?sessionId=${encodeURIComponent(sid)}`;
    await Promise.all(pendingJobs.map(async job => {
      try {
        const token = await uploadFile(endpoint, job.captured, attachmentProvider, resizeEnabled);
        if (!token) throw new Error('附件上传未返回文件引用');
        job.resolve(token);
        replaceToken(job.placeholder, token);
      } catch (error) {
        job.reject(error);
        replaceToken(job.placeholder, job.placeholder.replace('⟦上传中:', '⟦上传失败:'));
        toast(error);
      }
    }));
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
