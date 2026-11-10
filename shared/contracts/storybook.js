import { normalizeFlow } from './flow.js';
export function normalizeStorybook(value) {
  // Also accept the normalized projection when restoring session state.
  const shots = value?.shots;
  if (!Array.isArray(shots) || !shots.length || shots.length > 40)
    throw new Error('故事板需要 1–40 个分镜');
  const ids = new Set();
  const nodes = [],
    edges = [];
  const clean = (item, shotId, frameId) => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.length > 100 ||
      ids.has(item.id)
    )
      throw new Error('分镜和关键帧需要唯一 ID');
    ids.add(item.id);
    const image = item.image ? String(item.image) : '';
    const node = {
      id: item.id,
      title: item.title,
      summary: item.description || '',
      detail: item.prompt || '',
      status: item.status || (image ? 'done' : 'pending'),
      artifacts: image ? [{ label: item.title, path: image, kind: 'file' }] : []
    };
    nodes.push(node);
    return { ...item, image, shotId, frameId };
  };
  const normalizedShots = shots.map((shot) => {
    const result = clean(shot, shot.id, undefined);
    if (shot.frames !== undefined && (!Array.isArray(shot.frames) || shot.frames.length > 20))
      throw new Error('每个分镜最多 20 个关键帧');
    result.frames = (shot.frames || []).map((frame) => clean(frame, shot.id, frame.id));
    return result;
  });
  for (let i = 1; i < shots.length; i++) edges.push({ from: shots[i - 1].id, to: shots[i].id });
  for (const shot of normalizedShots)
    for (const frame of shot.frames) edges.push({ from: shot.id, to: frame.id });
  const graph = normalizeFlow({ title: value.title || '故事板', nodes, edges });
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const shot of normalizedShots) {
    for (const item of [shot, ...shot.frames]) {
      const node = byId.get(item.id);
      Object.assign(node, { shotId: item.shotId, frameId: item.frameId });
      // Keep the card projection consistent with the validated graph contract.
      Object.assign(item, {
        title: node.title,
        description: node.summary,
        prompt: node.detail,
        status: node.status,
        image: node.artifacts[0]?.path || ''
      });
    }
  }
  return { ...graph, shots: normalizedShots };
}
