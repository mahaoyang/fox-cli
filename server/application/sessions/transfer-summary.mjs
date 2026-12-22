import { omitFlowInstructions } from '../../../shared/contracts/flow-instruction.js';
import { encodeTransferRow as encode } from '../../../shared/contracts/session-transfer.js';
import { updateMetadata } from '../../../shared/policies/providers.js';

const bytes = value => Buffer.byteLength(value, 'utf8');
const OMIT_SUMMARY = '[摘要超出迁移预算的段落已省略；原摘要保留在本地历史中]';

export function portableCheckpoint(entry) {
  let checkpoint = entry.transferCheckpoint;
  for (const [index, packet] of (entry.events || []).entries()) {
    const meta = updateMetadata(packet.update || packet);
    if (meta.kind === 'summarization_completed' && typeof meta.conversationSummary === 'string' && meta.conversationSummary.trim()) checkpoint = { summary: meta.conversationSummary, eventIndex: index + 1 };
  }
  return checkpoint;
}

export function budgetSummary(text, limit, formatter) {
  let formatted = formatter.format(omitFlowInstructions(text));
  if (bytes(encode('summary', formatted.text)) <= limit) return { row: encode('summary', formatted.text), truncated: false, hasContent: true };
  formatted = formatter.format(omitFlowInstructions(text), { namesOnly: true });
  if (bytes(encode('summary', formatted.text)) <= limit) return { row: encode('summary', formatted.text), truncated: false, hasContent: true };
  // Never cut a path, sentence fragment or JSON escape. Keep whole paragraphs,
  // alternating the beginning and end, and explicitly mark the gap.
  const paragraphs = formatted.text.split(/\n+/).filter(Boolean), selected = new Map();
  let head = 0, tail = paragraphs.length - 1, used = bytes(encode('summary', OMIT_SUMMARY)) + 2;
  const render = () => [...selected].sort(([a],[b]) => a-b).map(([,value])=>value).join('\n') + '\n' + OMIT_SUMMARY;
  while (head <= tail) {
    for (const index of head === tail ? [head] : [head, tail]) {
      const cost = bytes(JSON.stringify(paragraphs[index])) - 2 + 2;
      if (used + cost <= limit) { selected.set(index, paragraphs[index]); used += cost; }
    }
    head++; tail--;
  }
  return { row: encode('summary', render()), truncated: true, hasContent: selected.size > 0 };
}
