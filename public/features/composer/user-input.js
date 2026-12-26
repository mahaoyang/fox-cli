import { WORK_TEXT_LIMIT } from '../../../shared/contracts/work-state.js';
import { agentExecution, currentAgentSession } from '../../../shared/policies/agent-features.js';
import { hasPendingAttachments, hasFailedAttachments, registerPendingUpload, resolvePendingAttachments } from './pending-attachments.js';
import { toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { attachmentAdapter } from '../../../shared/policies/attachment-adapters/index.js';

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

const clipboardExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
]);

async function uploadClipboardImage(endpoint, file, name) {
  // Hash and encode one snapshot, even if the source changes during the request.
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const image = { source: 'clipboard-image', name, hash };
  const cached = await api(endpoint, 'POST', image);
  if (cached.token) return cached.token;
  const data = await readBase64(new Blob([bytes]));
  const result = await api(endpoint, 'POST', { ...image, data });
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
      if (resolved.length > WORK_TEXT_LIMIT) throw new Error('内容过长，请分批提交');
      return resolved;
    },
  };
}

// Shared file transfer for text editors; callers own draft insertion and lifecycle.
export function bindUserInputFiles({ input, wrap, selected, ensureSession, replaceAttachment }) {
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
  async function attach(files, pasted) {
    const start = input.selectionStart, stop = input.selectionEnd, item = selected();
    if (!item || !files.length) return;
    const { attachmentProvider } = agentExecution(item.provider, currentAgentSession(item));
    const initialTokens = [];
    const pendingJobs = [];
    for (const { file, directory } of files) {
      const path = nativeFilePath(file);
      if (path) {
        initialTokens.push(`⟦${directory ? '目录' : '路径'}:${encodeURIComponent(path)}⟧`);
        continue;
      }
      const ext = pasted && !directory && clipboardExtensions.get(file?.type);
      if (!ext) {
        toast('无法获取原件路径，请在桌面版拖入文件或粘贴完整路径');
        continue;
      }
      if (file.size > attachmentAdapter(attachmentProvider).inlineImageBytes) {
        toast('剪贴板图片过大，请保存后拖入原件');
        continue;
      }
      const name = file.name.toLowerCase().endsWith('.' + ext) || (ext === 'jpg' && /\.jpeg$/i.test(file.name))
        ? file.name : `image.${ext}`;
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      const { token } = registerPendingUpload(name, promise);
      initialTokens.push(token);
      pendingJobs.push({ file, name, placeholder: token, resolve, reject });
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
        const token = await uploadClipboardImage(endpoint, job.file, job.name);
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
  function capture(event, transfer, pasted) {
    // Electron can resolve the original paths only while the transfer is readable.
    const items = [...transfer.items].filter(item => item.kind === 'file');
    const files = items.length
      ? items.map(item => ({ file: item.getAsFile(), directory: item.webkitGetAsEntry?.()?.isDirectory }))
      : [...transfer.files].map(file => ({ file }));
    if (!files.length) return;
    event.preventDefault();
    if (!pasted) event.stopPropagation();
    void attach(files, pasted);
  }
  input.addEventListener('paste', event => capture(event, event.clipboardData, true));
  wrap.addEventListener('dragover',e => {if(e.dataTransfer.types.includes('Files')) {e.preventDefault(); e.dataTransfer.dropEffect='copy';}});
  wrap.addEventListener('drop', event => capture(event, event.dataTransfer, false));
}
