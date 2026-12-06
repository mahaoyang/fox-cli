export const PENDING_ATTACHMENT_SOURCE = /⟦(?:上传中|上传失败):([^:⟧\n]+):([^⟧\n]*)⟧/.source;
const pendingAttachment = new RegExp(PENDING_ATTACHMENT_SOURCE);

export function hasPendingAttachments(text) {
  return pendingAttachment.test(String(text || ''));
}
