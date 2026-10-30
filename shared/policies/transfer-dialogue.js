import { TRANSFER_DIALOGUE_ROLES } from '../contracts/session-transfer.js';
// Shared by every provider when serializing historical dialogue for migration.
// UI status markers remain archived and visible; they are not assistant input.
// Use typed roles rather than matching labels in user/assistant text.
export function isTransferDialogue(message) {
  return !!message && TRANSFER_DIALOGUE_ROLES.includes(message.role) && typeof message.text === 'string';
}
