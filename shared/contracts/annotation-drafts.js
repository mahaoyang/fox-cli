// Persist plain data only; bounds match the annotation editor and transport limits.
export function normalizeAnnotations(items) {
  return items.slice(0, 100).filter(item => item && typeof item.id === 'string' && typeof item.instruction === 'string').map(item => {
    const clean = {};
    for (const key of ['id', 'shotId', 'frameId', 'graphId', 'graph', 'nodeId', 'label', 'path', 'kind', 'quote', 'instruction'])
      if (typeof item[key] === 'string') clean[key] = item[key].slice(0, key === 'instruction' ? 2000 : key === 'path' ? 4096 : key === 'graphId' || key === 'id' || key === 'nodeId' ? 100 : 4000);
    if (['fox-storybook', 'fox-flow'].includes(item.protocol)) clean.protocol = item.protocol;
    for (const key of ['seconds', 'line']) if (Number.isFinite(item[key])) clean[key] = item[key];
    return clean;
  });
}
