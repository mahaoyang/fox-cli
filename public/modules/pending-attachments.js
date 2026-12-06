import { hasPendingAttachments, PENDING_ATTACHMENT_SOURCE } from '../../shared/contracts/pending-attachment.js';

export { hasPendingAttachments };
const PENDING_PATTERN = new RegExp(PENDING_ATTACHMENT_SOURCE, 'g');
const FAILED_CHECK = /⟦上传失败:[^:⟧\n]+:[^⟧\n]*⟧/;
const PENDING_EXACT = new RegExp(`^${PENDING_ATTACHMENT_SOURCE}$`);
const CLEANUP_TTL_MS = 5 * 60 * 1000;

const uploads = new Map();

export function makePendingToken(id, name) {
  const safeName = String(name || '附件').replace(/[⟧\r\n]/g, '').trim() || '附件';
  return `⟦上传中:${id}:${safeName}⟧`;
}

export function parsePendingToken(token) {
  const match = String(token || '').match(PENDING_EXACT);
  if (!match) return null;
  return { id: match[1], name: match[2] || '附件', failed: match[0].startsWith('⟦上传失败:') };
}

export function hasFailedAttachments(text) {
  return FAILED_CHECK.test(text);
}

export function registerPendingUpload(name, promise) {
  const id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)).slice(0, 8);
  const token = makePendingToken(id, name);
  const entry = { id, name, token, promise, status: 'pending', resolvedToken: null, error: null };
  uploads.set(id, entry);
  Promise.resolve(promise).then(
    resolvedToken => {
      entry.status = 'resolved';
      entry.resolvedToken = resolvedToken;
      setTimeout(() => { if (uploads.get(id) === entry) uploads.delete(id); }, CLEANUP_TTL_MS);
    },
    error => {
      entry.status = 'rejected';
      entry.error = error;
      setTimeout(() => { if (uploads.get(id) === entry) uploads.delete(id); }, CLEANUP_TTL_MS);
    }
  );
  return { id, token };
}

export async function resolvePendingAttachments(text) {
  const source = String(text ?? '');
  const matches = [...source.matchAll(PENDING_PATTERN)];
  if (!matches.length) return source;
  const resolvedByToken = new Map();
  await Promise.all(matches.map(async match => {
    const fullToken = match[0];
    if (resolvedByToken.has(fullToken)) return;
    const id = match[1], name = match[2] || '附件';
    if (fullToken.startsWith('⟦上传失败:')) throw new Error(`附件「${name}」上传失败，请重新粘贴`);
    const entry = uploads.get(id);
    if (!entry) throw new Error(`附件「${name}」上传状态已失效，请重新粘贴`);
    const resolved = await entry.promise;
    if (!resolved) throw new Error(`附件「${name}」上传失败`);
    resolvedByToken.set(fullToken, resolved);
  }));
  return source.replace(PENDING_PATTERN, fullToken => resolvedByToken.get(fullToken) ?? fullToken);
}

export function stripPendingTokens(text) {
  return String(text ?? '').replace(PENDING_PATTERN, '').replace(/ {2,}/g, ' ').trim();
}
