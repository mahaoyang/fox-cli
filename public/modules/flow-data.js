// Bounded DAG contract; positions are derived, never supplied by the agent.
export function normalizeFlow(value) {
  if (!value || !Array.isArray(value.nodes) || !value.nodes.length || value.nodes.length > 80) throw new Error('节点数量需要在 1–80 之间');
  const text = (v, limit) => String(v ?? '').slice(0, limit);
  const nodes = value.nodes.map(n => ({ id: text(n.id, 100), title: text(n.title, 160), summary: text(n.summary, 500), detail: text(n.detail, 6000), status: ['pending', 'running', 'done', 'error'].includes(n.status) ? n.status : 'pending' }));
  const ids = new Set(nodes.map(n => n.id));
  if (ids.size !== nodes.length || nodes.some(n => !n.id || !n.title)) throw new Error('节点需要唯一 id 和标题');
  if (value.edges !== undefined && !Array.isArray(value.edges)) throw new Error('edges 需要是数组');
  const edges = (value.edges || []).map(e => ({ from: text(e.from, 100), to: text(e.to, 100), label: text(e.label, 100) }));
  if (edges.length > 160 || edges.some(e => !ids.has(e.from) || !ids.has(e.to))) throw new Error('连线数量过多或引用了不存在的节点');
  const ranks = new Map(nodes.map(n => [n.id, 0])), degree = new Map(nodes.map(n => [n.id, 0]));
  for (const e of edges) degree.set(e.to, degree.get(e.to) + 1);
  const queue = nodes.filter(n => !degree.get(n.id)).map(n => n.id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift(); visited++;
    for (const e of edges.filter(e => e.from === id)) {
      ranks.set(e.to, Math.max(ranks.get(e.to), ranks.get(id) + 1));
      degree.set(e.to, degree.get(e.to) - 1);
      if (!degree.get(e.to)) queue.push(e.to);
    }
  }
  if (visited !== nodes.length) throw new Error('暂不支持循环连线，请使用分支和汇合');
  return { title: text(value.title || '框图', 160), nodes, edges, levels: nodes.map(n => ranks.get(n.id)) };
}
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
