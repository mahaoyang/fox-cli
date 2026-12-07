// CCR is a relay: show only the figure, not which underlying CLI counted it.
export const briefContextTooltip = provider => provider === 'ccr';
// Shared provider catalog. Persist the provider ID, never infer it from a profile name.
export const providers = Object.freeze({
  claude: { id: 'claude', name: 'Claude Code', binary: 'claude', protocol: 'Stream JSON', icon: '/claude.svg' },
  codex: { id: 'codex', name: 'Codex', binary: 'codex', pathKey: 'codexPath', protocol: 'App Server', icon: '/codex.svg' },
  antigravity: { id: 'antigravity', name: 'Antigravity', binary: 'agy', protocol: 'ACP', icon: '/antigravity.svg' },
  kiro: { id: 'kiro', name: 'Kiro', binary: 'kiro-cli', pathKey: 'kiroPath', protocol: 'ACP V3', icon: '/kiro.svg' },
  ccr: { id: 'ccr', name: 'CCR 客户端', binary: '', pathKey: '', protocol: 'Codex App Server / Claude Code', icon: '/github.svg' },
  deepseek: { id: 'deepseek', name: 'DeepSeek', binary: '', pathKey: '', protocol: 'Chat Completions API', icon: '/deepseek.svg' },
});
export const providerOrder = Object.freeze(['claude', 'codex', 'antigravity', 'kiro', 'ccr', 'deepseek']);
export const providerFor = item => providers[item?.provider || 'kiro'] || providers.kiro;
export function extensions(init) {
  const meta = init?.agentCapabilities?._meta;
  return [meta?.fox?.extensionMethods, meta?.kiro?.extensionMethods]
    .filter(Array.isArray)
    .flat()
    .filter(method => typeof method === 'string');
}
export const updateMetadata = update => update?._meta?.fox || update?._meta?.kiro || {};

// Kiro reports actual per-turn billing separately from account quota.
export function turnCredits(update) {
  const summaries = update?._meta?.kiro?.promptTurnSummaries;
  if (!Array.isArray(summaries)) return undefined;
  const credits = summaries.filter(s => s.unit === 'credit' && typeof s.usage === 'number' && Number.isFinite(s.usage) && s.usage >= 0);
  return credits.length ? credits.reduce((sum, s) => sum + s.usage, 0) : undefined;
}

// Read historical balance estimates for compatibility. New turns use only CLI-reported credits.
export function creditEstimate(update) {
  const meta = updateMetadata(update);
  if (meta.kind !== 'credit_estimate' || !['turn', 'compaction'].includes(meta.target)) return undefined;
  return Number.isFinite(meta.credits) && meta.credits > 0 ? { target: meta.target, credits: meta.credits } : undefined;
}

// Attach an estimate to the turn or compaction notice it belongs to. Returns whether it was applied.
export function applyCreditEstimate(messages, { target, credits }, { create = false } = {}) {
  if (target === 'compaction') {
    const notice = [...messages].reverse().find(m => m.role === 'status' && m.compaction);
    if (!notice || notice.credits !== undefined) return false;
    Object.assign(notice, { credits, creditsEstimated: true });
    return true;
  }
  const lastUser = messages.map(m => m.role).lastIndexOf('user');
  const reply = [...messages.slice(lastUser + 1)].reverse().find(m => m.role === 'assistant');
  if (reply) {
    if (reply.credits !== undefined) return false;
    Object.assign(reply, { credits, creditsEstimated: true });
    return true;
  }
  if (!create) return false;
  messages.push({ role: 'status', text: '已中断', credits, creditsEstimated: true });
  return true;
}
