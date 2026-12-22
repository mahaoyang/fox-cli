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
export function bindTranscriptCopy({ roots = '.messages, #history-preview-messages', doc = document, quietMode = () => false } = {}) {
  doc.addEventListener('copy', event => {
    const selection = doc.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0), host = range.commonAncestorContainer;
    if (!(host.nodeType === 1 ? host : host.parentElement)?.closest(roots)) return;
    const quiet = quietMode();
    const stepSelector = quiet === 'fold'
      ? '.tool-card:not([open]), .thought-card:not([open]), .quiet-hidden, .quiet-more'
      : '.tool-card, .thought-card, .quiet-hidden, .quiet-more';
    const ancestor = host.nodeType === 1 ? host : host.parentElement;
    if (quiet && ancestor.closest(stepSelector)) {
      event.preventDefault();
      return;
    }
    // A selection ending on the last collapsed title misses its hidden siblings.
    const copy = range.cloneRange();
    const end = copy.endContainer;
    const endElement = end.nodeType === 1 ? end : end.parentElement;
    const label = endElement.closest('.output-fold-label');
    const fold = endElement.closest('details.output-fold:not([open])');
    const hint = fold?.querySelector(':scope > summary .output-expand-hint')?.firstChild;
    const coversHint = hint && copy.comparePoint(hint, 0) === 0 && copy.comparePoint(hint, hint.length) === 0;
    if (fold && (coversHint || (label && end === label.lastChild && copy.endOffset === label.textContent.length))) {
      copy.setEndAfter(fold);
    }
    const fragment = copy.cloneContents();
    const omitted = !quiet ? [] : fragment.querySelectorAll(stepSelector);
    for (const node of omitted) node.remove();
    // Expand only the detached copy so the transcript keeps its scroll and disclosure state.
    const folded = fragment.querySelectorAll('details:not([open])');
    if (!coversHint && !omitted.length && !folded.length && !fragment.querySelector('.prompt-file[data-token]')) return;
    for (const detail of folded) detail.open = true;
    fragment.querySelectorAll('.output-expand-hint').forEach(node => node.remove());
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
