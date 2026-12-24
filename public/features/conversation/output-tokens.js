import { estimateOutputTokens } from '../../../shared/policies/output-progress.js';

// The UI counts a nonempty fragment as at least one token.
export function estimateTokens(text) {
  return text ? Math.max(1, Math.round(estimateOutputTokens(text))) : 0;
}

export function currentTurnTokens(messages, turn) {
  if (turn?.liveTokens != null) return turn.liveTokens;
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m === turn) break;
    if (m.historyOnly) continue;
    if (m.role === 'assistant' || m.role === 'thought') {
      total += Number.isFinite(m.outputTokens) && m.outputTokens > 0 ? m.outputTokens : estimateTokens(m.text);
    }
    // Tool arguments are model output too; ACP agents report them only on the tool card.
    if (m.role === 'tool') total += estimateTokens(m.input);
  }
  return total;
}
