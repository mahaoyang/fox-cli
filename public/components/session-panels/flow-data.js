import { normalizeFlow } from '../../../shared/contracts/flow.js';
export { normalizeFlow } from '../../../shared/contracts/flow.js';
export function latestFlow(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'assistant') continue;
    const matches = [...String(messages[i].text || '').matchAll(/```fox-flow\s*\n([\s\S]*?)\n```/g)];
    for (const match of matches.reverse()) {
      try { return normalizeFlow(JSON.parse(match[1])); } catch { /* Incomplete/invalid updates retain the last valid diagram. */ }
    }
  }
  return null;
}
