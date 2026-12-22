import { attachmentToken, readAttachmentToken } from '../../../shared/contracts/attachment.js';
import { tokenizePaths } from '../../../shared/policies/local-paths.js';
import { readFlowInstruction, flowInstructionLabel } from '../../../shared/contracts/flow-instruction.js';
// Copy keeps attachment/directory tokens in a private clipboard format so pasting into the composer restores chips.
// text/plain stays readable for other apps: chips become their real paths (or file names).
export const PROMPT_MIME = 'application/x-fox-prompt';
const tokenPattern = /⟦[^⟧\n]+⟧/g;
let libraryFiles = [], currentSession = () => null, legacyFiles = () => ({});
export function setClipboardAttachments(files, sessionId, resolveLegacy = () => ({})) { libraryFiles = files; currentSession = sessionId; legacyFiles = resolveLegacy; }
function portableText(text, sessionId = currentSession()) {
  return String(text).replace(tokenPattern, token => {
    if (readAttachmentToken(token)) return token;
    const alias = JSON.stringify([sessionId, token]);
    const ref = legacyFiles(sessionId)?.[token];
    return libraryFiles.find(file => file.aliases?.includes(alias))?.token || (ref?.path && !ref.local ? attachmentToken(ref.path, ref.name) : token);
  });
}
function restorePaths(text) {
  // The plain clipboard from external editors contains real paths, not private formats.
  for (const file of [...libraryFiles].sort((a, b) => b.path.length - a.path.length)) {
    if (text.includes(file.path)) text = text.split(file.path).join(file.token);
  }
  return text;
}

const safeDecode = value => { try { return decodeURIComponent(value); } catch { return value; } };

export function plainText(text) {
  return String(text ?? '').replace(tokenPattern, token => {
    const attachment = readAttachmentToken(token);
    if (attachment) return attachment.path;
    const raw = token.slice(1, -1);
    if (raw.startsWith('框图指令:')) {
      try { return `[${flowInstructionLabel(readFlowInstruction(raw.slice(5)))}]`; } catch {}
    }
    return /^(?:路径|目录):/.test(raw) ? safeDecode(raw.slice(3)) : raw;
  });
}

// Fallback for clipboards that drop custom formats: remember what this app last wrote.
let last = null;
export function writePromptClipboard(data, tokenText, sessionId) {
  tokenText = portableText(tokenText, sessionId);
  const plain = plainText(tokenText);
  data.setData('text/plain', plain);
  if (plain !== tokenText) {
    data.setData(PROMPT_MIME, tokenText);
    last = { plain, tokenText };
  } else last = null;
}
export function readPromptClipboard(data) {
  const custom = data.getData(PROMPT_MIME);
  if (custom) return portableText(custom);
  const plain = data.getData('text/plain');
  return last && last.plain === plain ? last.tokenText : tokenizePaths(restorePaths(plain));
}

// Copying chips out of the transcript or history preview.
export function bindTranscriptCopy({ roots = '.messages, #history-preview-messages', doc = document, includeFolded = () => false } = {}) {
  doc.addEventListener('copy', event => {
    const selection = doc.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0), host = range.commonAncestorContainer;
    if (!(host.nodeType === 1 ? host : host.parentElement)?.closest(roots)) return;
    const fragment = range.cloneContents();
    // Expand only the selected copy. Live disclosures and scroll position stay untouched.
    const expand = includeFolded();
    if (!expand) fragment.querySelectorAll('.quiet-hidden').forEach(node => node.remove());
    const folded = fragment.querySelectorAll('details:not([open])');
    if (expand) for (const detail of folded) detail.open = true;
    if (!(expand && folded.length) && !fragment.querySelector('.prompt-file[data-token]')) return;
    for (const chip of fragment.querySelectorAll('.prompt-file[data-token]')) chip.replaceWith(doc.createTextNode(chip.dataset.copyText || chip.dataset.token));
    // innerText needs a rendered element to keep the original line breaks.
    const holder = doc.createElement('div');
    holder.style.cssText = 'position:fixed;left:-99999px;top:0;white-space:pre-wrap;';
    holder.append(fragment); doc.body.append(holder);
    const tokenText = holder.innerText; holder.remove();
    const context = (host.nodeType === 1 ? host : host.parentElement)?.closest('[data-session-context]');
    event.preventDefault(); writePromptClipboard(event.clipboardData, tokenText, context?.dataset.sessionContext);
  });
}
