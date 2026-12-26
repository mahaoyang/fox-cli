import { toolPaths } from './tool-paths.js';
import { compactionText } from './compaction.js';
// Fold persisted ACP updates without touching the live conversation or connecting a CLI.
import { contentText } from './content.js';
import { updateMetadata, turnCredits, creditEstimate, applyCreditEstimate } from './providers.js';
export function previewMessages(events = [], { includeToolDetails = true } = {}) {
  const messages = [];
  for (const packet of events) {
    const u = packet.update || packet, kind = u.sessionUpdate;
    const origin = packet.historyOrigin ? { historyOrigin: packet.historyOrigin, historyProvider: packet.historyProvider } : {};
    if (kind === 'fox_compaction') {
      messages.push({ role: 'status', text: compactionText(u), compaction: true, ...origin });
    } else if (kind === 'user_message_chunk') {
      const text = contentText(packet.historyText ?? u.content);
      if (u._meta?.foxContextNotes) messages.push({ role: 'status', ...origin, text: u._meta.foxContextNotes.map(note => note.text).join('，') });
      const mainBot = u._meta?.foxMainBot === true, last = messages.at(-1);
      if (text && !(last?.role === 'user' && last.text === text && last.historyOrigin === packet.historyOrigin && !!last.mainBot === mainBot)) messages.push({ role: 'user', text, ...(mainBot && { mainBot }), ...origin });
    } else if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const role = kind === 'agent_thought_chunk' ? 'thought' : 'assistant';
      let last = u.messageId ? messages.find(m => m.messageId === u.messageId && m.role === role && m.historyOrigin === packet.historyOrigin) : messages.at(-1);
      if (!last || last.role !== role || last.historyOrigin !== packet.historyOrigin || (!u.messageId && last.final)) { last = { role, text: '', messageId: u.messageId, ...origin }; messages.push(last); }
      last.text = u.replace ? contentText(u.content) : last.text + contentText(u.content);
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      let card = messages.find(m => m.toolCallId === u.toolCallId && m.role === 'tool' && m.historyOrigin === packet.historyOrigin);
      if (!card) { card = { role: 'tool', ...origin, toolCallId: u.toolCallId, title: '工具调用', status: 'pending' }; messages.push(card); }
      if (!includeToolDetails) continue;
      if (u.cwd || u.locations || u.rawInput != null) Object.assign(card, toolPaths(u));
      if (u.title || u.kind) card.title = u.title || u.kind;
      if (u.status) card.status = u.status;
      if (u.outputDelta !== undefined) card.output = (card.output || '') + u.outputDelta;
      else if (u.content !== undefined || u.rawOutput !== undefined) card.output = contentText(u.content ?? u.rawOutput);
      if (u.rawInput !== undefined) card.input = contentText(u.rawInput);
    } else if (kind === 'session_info_update') {
      const meta = updateMetadata(u);
      if (meta.kind === 'message_completed') { const message = messages.find(m => m.messageId === meta.messageId && m.historyOrigin === packet.historyOrigin); if (message) message.final = true; }
      if (meta.kind === 'turn_completion') { const message = messages.findLast(m => m.role === 'assistant' && m.historyOrigin === packet.historyOrigin); if (message) { message.final = true; const credits = turnCredits(u); if (credits !== undefined) { message.credits = credits; delete message.creditsEstimated; } } }
      const estimate = creditEstimate(u); if (estimate) applyCreditEstimate(messages, estimate);
    }
  }
  return messages;
}
