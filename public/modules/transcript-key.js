// Providers may reuse one native message ID for both reasoning and reply text.
// Keep their DOM records and imported history separate, just as message merging does.
export function transcriptKey(message, index) {
  const kind = message.id != null ? 'id' : message.messageId != null ? 'messageId' : message.toolCallId != null ? 'toolCallId' : 'index';
  return JSON.stringify([message.role, message.historyOrigin ?? null, kind, message.id ?? message.messageId ?? message.toolCallId ?? message.historyKey ?? index]);
}
