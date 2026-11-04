import { appendHistory } from '../../domain/history.mjs';
import { turnCredits } from '../../../shared/policies/providers.js';

const READ_TIMEOUT = 8000;
const RETRY_DELAYS = [0, 2000, 4000];

// Kiro reports no credits for interrupted turns or compaction. Measure them as the change in the
// account's used balance, and skip the measurement whenever another task on the same account
// overlapped, since the change could then belong to either task.
export function createCreditMeter({ rpc, operation, instances, saveConversations = () => {}, publish = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const open = new Map();

  async function used(id) {
    try {
      const result = await rpc(id, operation(id, 'usage'), {}, READ_TIMEOUT);
      const credit = result?.data?.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
      return credit && credit.hasLimit !== false && Number.isFinite(credit.used) ? credit.used : null;
    } catch { return null; }
  }

  function begin(id) {
    if (instances.get(id)?.provider !== 'kiro') return null;
    const tokens = open.get(id) || new Set();
    open.set(id, tokens);
    const token = { id, tainted: tokens.size > 0, baseline: null };
    for (const other of tokens) other.tainted = true;
    tokens.add(token);
    token.baseline = used(id);
    return token;
  }

  function release(token) {
    const tokens = open.get(token.id);
    tokens?.delete(token);
    if (tokens && !tokens.size) open.delete(token.id);
  }

  // Resolves to the measured credits, or undefined when nothing trustworthy was measured.
  // `reported()` stops the measurement once the CLI delivers its own figure.
  async function settle(token, reported = () => false) {
    if (!token) return undefined;
    try {
      const before = await token.baseline;
      if (before === null) return undefined;
      for (const delay of RETRY_DELAYS) {
        if (delay) await wait(delay);
        if (token.tainted || reported()) return undefined;
        const after = await used(token.id);
        if (token.tainted || reported()) return undefined;
        const delta = after === null ? 0 : Math.round((after - before) * 10000) / 10000;
        if (delta > 0) return delta;
      }
      return undefined;
    } finally { release(token); }
  }

  // True once the CLI reported credits for a turn, looking only at events after `from`.
  const turnReported = (entry, from) => () => (entry.events || []).slice(from).some(packet => turnCredits(packet.update || packet) !== undefined);

  // Persist the estimate with the conversation so a reload or history view shows the same figure.
  async function report(id, sessionId, entry, target, credits) {
    const packet = { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'credit_estimate', target, credits, basis: 'balance-delta' } } } };
    appendHistory(entry, packet);
    await saveConversations();
    publish(id, 'acp-update', packet);
  }

  // Fire-and-forget: the session lock is released without waiting for the balance to settle.
  function measure(token, id, sessionId, entry, target, reported) {
    if (!token) return;
    void settle(token, reported).then(credits => credits === undefined ? undefined : report(id, sessionId, entry, target, credits)).catch(error => { publish(id, 'log', { text: `用量保存失败：${error.message}` }); });
  }

  return { begin, settle, turnReported, measure, report, discard: token => { if (token) release(token); } };
}
