import { parseBackgrounds } from '../../../shared/policies/background-request.js';
import { readAttachmentToken, inlineTokenPattern } from '../../../shared/contracts/attachment.js';
import { readFlowInstruction, flowInstructionLabel } from '../../../shared/contracts/flow-instruction.js';
import { parsePendingToken } from './pending-attachments.js';
import { readCites, citeSummary } from '../../../shared/contracts/flow-cites.js';
import { esc } from '../../ui/dom.js';
import { baseName, chipName, fileIcons, fileKind } from '../../ui/file-chip.js';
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
      return { name: baseName(path), kind: raw.startsWith('目录:') ? 'folder' : fileKind(path), path };
    } catch { /* Treat malformed references as ordinary attachments. */ }
  }
  return withLabel({ name: raw.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim(), kind: fileKind(raw) });
}
// Shared by the draft editor, live transcript and saved conversation previews.
export function renderAttachment(token) {
  const {name,label=name,kind,path,uploading,failed}=attachmentLabel(token);
  const title = failed ? `${name}（上传失败，请移除后重新粘贴）` : uploading ? `${name}（上传中…）` : label !== name ? name : (path || name);
  return `<span class="prompt-file${failed ? ' is-upload-failed' : uploading ? ' is-uploading' : ''}" contenteditable="false" data-token="${esc(token)}" data-kind="${kind}"${/\p{Script=Han}/u.test(label) ? ' data-cjk' : ''}${uploading ? ' data-uploading="true"' : ''}${path ? ` data-path="${esc(path)}"` : ''} title="${esc(title)}" aria-label="${kind==='instruction'?'框图指令':kind==='folder'?'目录':'附件'}：${esc(title)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${fileIcons[kind]}"/></svg>${chipName(label, esc)}</span>`;
}
export function renderUserText(text) {
  text = String(text ?? '');
  const tasks = parseBackgrounds(text).filter(task => task.closed && !task.error);
  if (!tasks.length) return renderInline(text);
  let out = '', cursor = 0;
  for (const task of tasks) {
    if (task.start > cursor) out += renderInline(text.slice(cursor, task.start));
    out += '<span class="background-tag" title="后台任务"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#layers"></use></svg>' +
      renderInline(task.body) + '</span>';
    cursor = task.end;
  }
  return out + renderInline(text.slice(cursor));
}
function renderInline(text) {
  let result='', end=0;
  for (const match of text.matchAll(inlineTokenPattern)) {
    result+=esc(text.slice(end,match.index))+renderAttachment(match[0]);
    end=match.index+match[0].length;
  }
  return result+esc(text.slice(end));
}
