import { updateMetadata } from '../../../shared/policies/providers.js';
import { buildTransferContext, preparePendingTransfer } from './transfer-context.mjs';

// Read only this profile's matching rollout. Never copy native/encrypted compaction
// state into another provider, and never interpret developer instructions as a summary.
export function createTransferContextPlanner({ transferReferences, readCompactedRollout }) {
  return async function transferContextPlan(entry, home, provider, references) {
    references ||= await transferReferences(entry);
    entry = { ...entry };
    preparePendingTransfer(entry, references);
    if (provider !== 'codex') return buildTransferContext(entry, {references});
    const sid = entry.session?.nativeSessionId || entry.sessionId;
    const rollout = await readCompactedRollout(home, sid);
    if (!rollout) return buildTransferContext(entry, { references });
    const { summary, events } = rollout;
    let boundary;
    for (const [index, packet] of (entry.events || []).entries()) {
      if (!packet.historyOnly && updateMetadata(packet.update || packet).kind === 'summarization_completed') boundary = index + 1;
    }
    // App messages retain original user wording and attachment tokens. Prefer
    // them when a known compact boundary exists, rather than re-reading embedded
    // file bodies from the native prompt representation.
    const portable = boundary !== undefined
      ? { ...entry, transferCheckpoint: undefined, transferSeed: { summary, messages: [], eventIndex: boundary, summaryEventIndex: boundary, opaqueCompact: !summary } }
      : { events, transferCheckpoint: summary ? { summary, eventIndex: 0 } : undefined };
    const plan = buildTransferContext(portable, { opaqueCompact: !summary, references });
    // Rollout offsets cannot be mapped onto Fox events without an explicit boundary.
    if (boundary === undefined) delete plan.seed.summaryEventIndex;
    plan.info.historyEvents = entry.events?.length || 0;
    plan.seed.eventIndex = entry.events?.length || 0;
    return plan;
  };
}
// Account transfers share global attachments; original paths remain valid for saved copies.
export async function moveTransferFiles(entry) {
  const files = structuredClone(entry.files || {});
  return { async finalize() { return files; }, async rollback() {} };
}
