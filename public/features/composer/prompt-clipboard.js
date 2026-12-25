import { attachmentToken, readAttachmentToken, inlineTokenPattern } from '../../../shared/contracts/attachment.js';
import { parseBackgrounds } from '../../../shared/policies/background-request.js';
import { tokenizePaths } from '../../../shared/policies/local-paths.js';
import { readFlowInstruction, flowInstructionLabel } from '../../../shared/contracts/flow-instruction.js';
// Copy keeps attachment/directory tokens in a private clipboard format so pasting into the composer restores chips.
// text/plain stays readable for other apps: chips become their real paths (or file names), background tasks their words.
export const PROMPT_MIME = 'application/x-fox-prompt';
let libraryFiles = [], currentSession = () => null, legacyFiles = () => ({});
export function setClipboardAttachments(files, sessionId, resolveLegacy = () => ({})) { libraryFiles = files; currentSession = sessionId; legacyFiles = resolveLegacy; }
function portableText(text, sessionId = currentSession()) {
  return String(text).replace(inlineTokenPattern, token => {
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

function withoutTaskShells(text) {
  let out = '', cursor = 0;
  for (const task of parseBackgrounds(text)) {
    if (!task.closed) continue;
    out += text.slice(cursor, task.start) + task.body;
    cursor = task.end;
  }
  return out + text.slice(cursor);
}

export function plainText(text) {
  return withoutTaskShells(String(text ?? '')).replace(inlineTokenPattern, token => {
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
