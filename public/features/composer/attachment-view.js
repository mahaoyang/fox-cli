import { parseBackgrounds } from '../../../shared/policies/background-request.js';
import { readAttachmentToken } from '../../../shared/contracts/attachment.js';
import { readFlowInstruction, flowInstructionLabel } from '../../../shared/contracts/flow-instruction.js';
import { parsePendingToken } from './pending-attachments.js';
import { readCites, citeSummary } from '../../../shared/contracts/flow-cites.js';
import { esc } from '../../ui/dom.js';
function fileKind(name) {
  const ext = name.replace(/ \(\d+\)(?=\.[^.]+$|$)/, '').split('.').pop().toLowerCase();
  if (/^(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/.test(ext)) return 'image';
  if (/^(js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|css|html|sh|sql|vue|svelte)$/.test(ext)) return 'code';
  if (/^(json|ya?ml|toml|xml|ini|csv)$/.test(ext)) return 'data';
  if (/^(md|txt|log|rst|pdf|docx?|rtf)$/.test(ext)) return 'text';
  if (/^(zip|gz|tar|7z|rar)$/.test(ext)) return 'archive';
  if (/^(mp3|wav|ogg|flac|m4a)$/.test(ext)) return 'audio';
  if (/^(mp4|mov|webm|mkv)$/.test(ext)) return 'video';
  return 'file';
}
const paths = {
  folder:'M3 7V5h6l2 2h10v13H3z',
  file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6',
  image:'M4 3h16v18H4z M4 16l5-5 4 4 3-3 4 4 M8 7h.01',
  code:'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',
  instruction:'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5',
  data:'M8 3H5v7l-2 2 2 2v7h3 M16 3h3v7l2 2-2 2v7h-3 M10 9h4 M10 15h4',
  text:'M14 2H5v20h14V7z M14 2v6h5 M8 12h8 M8 16h6',
  archive:'M4 3h16v18H4z M10 3v3h4v3h-4v3h4v5h-4v-5',
  audio:'M9 18V5l12-2v13 M9 8l12-2 M9 18a3 3 0 1 1-3-3h3 M21 16a3 3 0 1 1-3-3h3',
  video:'M3 5h13v14H3z M16 10l5-3v10l-5-3'
};
// Pasted images carry generated names that say nothing; other files are told apart by theirs.
const withLabel = file => file.kind === 'image' ? { ...file, label: '图片' } : file;
function attachmentLabel(token) {
  const pending = parsePendingToken(token);
  if (pending) return withLabel({ name: pending.name, kind: fileKind(pending.name), uploading: !pending.failed, failed: pending.failed });
  const attachment = readAttachmentToken(token);
  if (attachment) return withLabel({ name: attachment.name, path: attachment.path, kind: fileKind(attachment.name) });
  const raw = token.slice(1, -1);
  if (raw.startsWith('框图指令:')) {
    try { return { name: flowInstructionLabel(readFlowInstruction(raw.slice(5))), kind: 'instruction' }; } catch {}
  }
  if (raw.startsWith('框图修改:')) {
    try { return { name: citeSummary(readCites(raw.slice(5))), kind: 'data' }; } catch {}
  }
  if (raw.startsWith('目录:') || raw.startsWith('路径:')) {
    try {
      const path = decodeURIComponent(raw.slice(3));
      return { name: path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path, kind: raw.startsWith('目录:') ? 'folder' : fileKind(path), path };
    } catch { /* Treat malformed references as ordinary attachments. */ }
  }
  return withLabel({ name: raw.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim(), kind: fileKind(raw) });
}
// Shared by the draft editor, live transcript and saved conversation previews.
export function renderAttachment(token) {
  const {name,label=name,kind,path,uploading,failed}=attachmentLabel(token);
  const title = failed ? `${name}（上传失败，请移除后重新粘贴）` : uploading ? `${name}（上传中…）` : label !== name ? name : (path || name);
  const tail=label.length>24 ? label.slice(-10) : '';
  return `<span class="prompt-file${failed ? ' is-upload-failed' : uploading ? ' is-uploading' : ''}" contenteditable="false" data-token="${esc(token)}" data-kind="${kind}"${/\p{Script=Han}/u.test(label) ? ' data-cjk' : ''}${uploading ? ' data-uploading="true"' : ''}${path ? ` data-path="${esc(path)}"` : ''} title="${esc(title)}" aria-label="${kind==='instruction'?'框图指令':kind==='folder'?'目录':'附件'}：${esc(title)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[kind]}"/></svg><span class="prompt-file-name"><span class="prompt-file-stem">${esc(tail ? label.slice(0,-10) : label)}</span><span class="prompt-file-suffix">${esc(tail)}</span></span></span>`;
}
export function renderUserText(text) {
  text = String(text ?? '');
  const tasks = parseBackgrounds(text).filter(task => task.closed && !task.error);
  if (!tasks.length) return renderInline(text);
  let out = '', cursor = 0;
  for (const task of tasks) {
    if (task.start > cursor) out += renderInline(text.slice(cursor, task.start));
    out += '<span class="background-tag"><span class="background-tag-bracket">「</span><span class="background-tag-label">后台执行 · </span><span class="background-tag-body">' +
      renderInline(task.body) + '</span><span class="background-tag-bracket">」</span></span>';
    cursor = task.end;
  }
  return out + renderInline(text.slice(cursor));
}
function renderInline(text) {
  let result='', end=0;
  for (const match of text.matchAll(/⟦[^⟧\n]+⟧/g)) {
    result+=esc(text.slice(end,match.index))+renderAttachment(match[0]);
    end=match.index+match[0].length;
  }
  return result+esc(text.slice(end));
}
