import { randomUUID } from 'node:crypto';
import { updateMetadata } from '../../../shared/policies/providers.js';
import { transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { buildTransferContext } from './transfer-context.mjs';
import { portableCheckpoint } from './transfer-summary.mjs';

const HANDOFF_CONTEXT_BYTES = 10000;
const dialogueKinds = new Set(['user_message_chunk', 'agent_message_chunk']);
const boundaryKinds = new Set(['message_completed', 'turn_completion']);

function portable(packet) {
  const update = packet.update || packet;
  return dialogueKinds.has(update.sessionUpdate)
    || (update.sessionUpdate === 'session_info_update' && boundaryKinds.has(updateMetadata(update).kind));
}

export function handoffHistory(events, target, origin, provider) {
  const seen = new Set((target.events || []).map(packet => packet.handoffId));
  const incoming = [];
  let identified = events;
  for (const [index, packet] of events.entries()) {
    if (!portable(packet)) continue;
    const handoffId = packet.handoffId || randomUUID();
    if (!packet.handoffId) {
      if (identified === events) identified = events.slice();
      identified[index] = { ...packet, handoffId };
    }
    if (seen.has(handoffId)) continue;
    seen.add(handoffId);
    incoming.push({
      ...structuredClone(packet), handoffId, sessionId: target.sessionId, historyOnly: true,
      historyOrigin: packet.historyOrigin || origin, historyProvider: packet.historyProvider || provider,
    });
  }
  return { identified, incoming };
}

// Only new peers share the source's ordering. Map its compact boundary to
// portable events, keeping the complete transcript available for the UI.
export function firstHandoffCheckpoint(source) {
  const seed = source.transferSeed;
  const checkpoint = portableCheckpoint(source) ?? (seed?.summary && Number.isInteger(seed.summaryEventIndex)
    ? { summary: seed.summary, eventIndex: seed.summaryEventIndex } : undefined);
  if (!checkpoint) return source.handoffCheckpoint;
  const eventIndex = source.events.slice(0, checkpoint.eventIndex).filter(portable).length;
  return { summary: checkpoint.summary, eventIndex };
}

export function handoffStart(entry) {
  return entry.handoffPending ? entry.events.findIndex(packet => packet.handoffId === entry.handoffPending) : -1;
}

export async function handoffPromptBlocks(entry, resolveReferences) {
  const start = handoffStart(entry);
  if (start < 0) return [];
  const pending = { cwd: entry.cwd, files: entry.files, events: entry.events.slice(start).filter(packet => packet.historyOnly && packet.historyOrigin && packet.handoffId) };
  const checkpoint = start === 0 ? entry.handoffCheckpoint : undefined;
  const references = await resolveReferences({ ...pending, continuation: checkpoint?.summary });
  const options = { references, handoff: true, maxBytes: HANDOFF_CONTEXT_BYTES };
  let plan = buildTransferContext({ ...pending, transferCheckpoint: checkpoint }, options);
  // If no complete summary paragraph fits, fall back to the raw recent history.
  if (checkpoint && !plan.info.hasSummary) plan = buildTransferContext(pending, options);
  return transferHistoryBlocks({ continuation: plan.context, continuationKind: 'handoff' });
}
