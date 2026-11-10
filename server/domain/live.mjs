import path from 'node:path';
import { normalizeStorybook } from '../../shared/contracts/storybook.js';
import { normalizeFlow } from '../../shared/contracts/flow.js';
import { liveError as fail } from '../../shared/contracts/live.js';

// Mutates only the candidate state; the application commits it after validation.
export function applyLiveOperation(state, request) {
  const payload = request.payload || {},
    type = request.type;
  const requireNode = () => {
    const node = state.graph?.nodes.find((node) => node.id === payload.nodeId);
    if (!node) throw fail('节点不存在');
    return node;
  };
  if (
    ['storybook.replace', 'flow.replace', 'flow.patch', 'node.update', 'check.update'].includes(type) &&
    request.baseRevision !== state.revision
  )
    throw fail('版本冲突，请重新读取 snapshot.json', 'revision_conflict', 409);
  if (type === 'storybook.replace') {
    state.storybook = normalizeStorybook(payload.graph || payload);
  } else if (type === 'flow.replace') {
    const graph = normalizeFlow(payload.graph || payload);
    // Observations belong to monitors, never to model narrative updates.
    for (const node of graph.nodes)
      node.observation = state.graph?.nodes.find((old) => old.id === node.id)?.observation || null;
    state.graph = graph;
  } else if (type === 'flow.patch') {
    if (!state.graph) throw fail('请先建立计划图');
    const removed = new Set(payload.removeNodeIds || []);
    const nodes = state.graph.nodes.filter((node) => !removed.has(node.id));
    for (const update of payload.nodes || []) {
      const index = nodes.findIndex((node) => node.id === update.id);
      if (index < 0) nodes.push({ ...update, observation: null });
      else nodes[index] = { ...nodes[index], ...update, observation: nodes[index].observation };
    }
    state.graph = normalizeFlow({
      ...state.graph,
      title: payload.title || state.graph.title,
      nodes,
      edges: payload.edges || state.graph.edges.filter((e) => !removed.has(e.from) && !removed.has(e.to))
    });
  } else if (type === 'node.update') {
    const node = requireNode();
    const { observation, id, ...update } = payload.update || {};
    Object.assign(node, update);
    state.graph = normalizeFlow(state.graph);
  } else if (type === 'check.update') {
    const node = requireNode();
    node.checks = payload.checks;
    state.graph = normalizeFlow(state.graph);
  } else if (type === 'watch.create') {
    requireNode();
    if (
      !/^[\w-]{1,100}$/.test(payload.watchId || '') ||
      !['json-file', 'file-exists'].includes(payload.source?.kind) ||
      !path.isAbsolute(payload.source?.path || '')
    )
      throw fail('监控需要 watchId、支持的类型和绝对路径');
    if (
      state.watches.some((watch) => watch.watchId === payload.watchId) ||
      state.watches.some((watch) => watch.active && watch.nodeId === payload.nodeId)
    )
      throw fail('监控已存在，或该节点已有活动监控');
    if (state.watches.length >= 80) throw fail('监控数量上限为 80');
    state.watches.push({
      watchId: payload.watchId,
      nodeId: payload.nodeId,
      source: payload.source,
      active: true,
      staleMs: Math.max(5000, Math.min(86400000, Number(payload.staleMs) || 60000))
    });
  } else if (type === 'watch.stop') {
    const watch = state.watches.find((watch) => watch.watchId === payload.watchId);
    if (!watch) throw fail('监控不存在');
    watch.active = false;
  } else if (type === 'events.ack') {
    if (!Number.isInteger(payload.throughSeq) || payload.throughSeq < 0 || payload.throughSeq > state.seq)
      throw fail('无效事件编号');
    for (const e of state.events) if (e.seq <= payload.throughSeq) e.delivery = 'processed';
  } else throw fail('不支持的协议操作');
  state.watches = state.watches.map((watch) =>
    state.graph?.nodes.some((node) => node.id === watch.nodeId) ? watch : { ...watch, active: false }
  );
  state.revision++;
  state.changes.push({
    revision: state.revision,
    type,
    reason: String(payload.reason || '').slice(0, 2000),
    at: new Date().toISOString()
  });
  state.changes = state.changes.slice(-200);
}
