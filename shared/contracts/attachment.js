// Inline chips include portable attachments, paths and legacy display tokens.
export const inlineTokenPattern = /⟦[^⟧\n]+⟧/g;

// Self-contained references survive clearing the source conversation and copying to other apps.
export function attachmentToken(file, name) {
  return `⟦附件:${encodeURIComponent(JSON.stringify({ path: file, name }))}⟧`;
}
export function readAttachmentToken(token) {
  if (!String(token).startsWith('⟦附件:') || !token.endsWith('⟧')) return null;
  try {
    const ref = JSON.parse(decodeURIComponent(token.slice(4, -1)));
    return typeof ref.path === 'string' && typeof ref.name === 'string' && !ref.path.includes('\0') ? ref : null;
  } catch { return null; }
}
