import { localPath } from '../policies/local-paths.js';
export function normalizeChecks(items = []) {
  if (!Array.isArray(items) || items.length > 40) throw new Error('每个节点最多 40 项检查');
  return items.map((c) => ({
    id: String(c.id || '').slice(0, 100),
    title: String(c.title || '').slice(0, 500),
    status: ['pending', 'passed', 'failed', 'unverified'].includes(c.status) ? c.status : 'pending',
    evidence: String(c.evidence || '').slice(0, 6000)
  }));
}
// Bounded DAG contract; positions are derived, never supplied by the agent.
export function normalizeFlow(value) {
  if (!value || !Array.isArray(value.nodes) || !value.nodes.length || value.nodes.length > 80)
    throw new Error('节点数量需要在 1–80 之间');
  const text = (v, limit) => String(v ?? '').slice(0, limit);
  const artifacts = (items) => {
    if (items === undefined) return [];
    if (!Array.isArray(items) || items.length > 40) throw new Error('每个节点最多 40 个交付物');
    return items.map((item) => {
      const path = localPath(text(item.path, 4096));
      if (!path) throw new Error('交付物需要有效的本地路径');
      return {
        path,
        kind: item.kind === 'directory' ? 'directory' : 'file',
        label: text(item.label || path.split(/[\\/]/).pop(), 160)
      };
    });
  };
  const nodes = value.nodes.map((n) => ({
    id: text(n.id, 100),
    title: text(n.title, 160),
    summary: text(n.summary, 500),
    detail: text(n.detail, 6000),
    plan: { goal: text(n.plan?.goal, 2000), acceptance: text(n.plan?.acceptance, 4000) },
    checks: normalizeChecks(n.checks),
    observation: n.observation
      ? {
          status: text(n.observation.status, 40),
          progress: Number.isFinite(n.observation.progress)
            ? Math.max(0, Math.min(100, n.observation.progress))
            : null,
          message: text(n.observation.message, 2000),
          observedAt: text(n.observation.observedAt, 100),
          stale: n.observation.stale === true
        }
      : null,
    artifacts: artifacts(n.artifacts),
    status: ['pending', 'running', 'done', 'error', 'waiting', 'skipped', 'cancelled'].includes(n.status)
      ? n.status
      : 'pending'
  }));
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length || nodes.some((n) => !n.id || !n.title))
    throw new Error('节点需要唯一 id 和标题');
  if (value.edges !== undefined && !Array.isArray(value.edges)) throw new Error('edges 需要是数组');
  const edges = (value.edges || []).map((e) => ({
    from: text(e.from ?? e.source, 100),
    to: text(e.to ?? e.target, 100),
    label: text(e.label, 100)
  }));
  if (edges.length > 160 || edges.some((e) => !ids.has(e.from) || !ids.has(e.to)))
    throw new Error('连线数量过多或引用了不存在的节点');
  const ranks = new Map(nodes.map((n) => [n.id, 0])),
    degree = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) degree.set(e.to, degree.get(e.to) + 1);
  const queue = nodes.filter((n) => !degree.get(n.id)).map((n) => n.id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited++;
    for (const e of edges.filter((e) => e.from === id)) {
      ranks.set(e.to, Math.max(ranks.get(e.to), ranks.get(id) + 1));
      degree.set(e.to, degree.get(e.to) - 1);
      if (!degree.get(e.to)) queue.push(e.to);
    }
  }
  if (visited !== nodes.length) throw new Error('暂不支持循环连线，请使用分支和汇合');
  return { title: text(value.title || '框图', 160), nodes, edges, levels: nodes.map((n) => ranks.get(n.id)) };
}
