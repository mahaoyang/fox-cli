import { draftCites, citePattern, readCites, citeToken } from '../../../shared/contracts/flow-cites.js';
import { createAnnotationRetention } from './annotation-retention.js';

function sameAnnotation(left, right) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

// The durable session work record is the only owner. Editors never write composer text.
export function createAnnotationDrafts(resources) {
  const listeners = new Set();
  const inFlight = new Set();
  const retention = createAnnotationRetention();
  const retain = (key, ids) => retention.retain(key, ids);
  function restore(key, ids) {
    set(key, retention.resolve(key, ids, get(key)));
  }
  const get = key => resources.get(key).annotations || [];
  function set(key, items, change) {
    retention.reconcile(key, get(key), items);
    resources.set(key, { annotations: structuredClone(items) });
    for (const listener of listeners) listener(key, change);
  }
  function migrate(key, text, fallback = []) {
    const legacy = draftCites(text);
    const current = get(key);
    const additions = [...legacy, ...(resources.get(key).annotations === undefined ? fallback : [])];
    if (additions.length) {
      const merged = new Map(current.map(item => [item.id, item]));
      for (const item of additions) {
        const id = item.id || crypto.randomUUID();
        if (!merged.has(id)) merged.set(id, { ...item, id });
      }
      set(key, [...merged.values()]);
    }
    return text.replace(citePattern, (token, encoded) => { try { readCites(encoded); return ''; } catch { return token; } });
  }
  function snapshot(key, body) {
    const items = structuredClone(get(key)).filter(item => item.instruction.trim());
    const previous = resources.get(key).annotationSubmission;
    const id = previous?.body === body && sameAnnotation(previous.items, items) ? previous.id : crypto.randomUUID();
    const encoded = items.map(item => citeToken({ title: item.graph, items: [item] })).join('\n');
    return { id, key, body, items, text: [body, encoded].filter(Boolean).join('\n').trim() };
  }
  function reserve(sent) { resources.set(sent.key, { annotationSubmission: { id: sent.id, body: sent.body, items: sent.items } }); }
  function begin(sent) {
    if (inFlight.has(sent.id)) return false;
    reserve(sent); inFlight.add(sent.id); return true;
  }
  function end(sent) { inFlight.delete(sent.id); }
  function restoreSubmission(sent) {
    const current = get(sent.key);
    const ids = new Set(current.map(item => item.id));
    const missing = sent.items.filter(item => !ids.has(item.id));
    if (missing.length) set(sent.key, [...structuredClone(missing), ...current]);
  }
  function consume(sent) {
    if (resources.get(sent.key).annotationSubmission?.id === sent.id) resources.set(sent.key, { annotationSubmission: null });
    const current = get(sent.key);
    const remaining = current.filter(item => !sent.items.some(old => old.id === item.id && sameAnnotation(old, item)));
    if (remaining.length !== current.length) set(sent.key, remaining, 'consumed');
  }
  return { get, set, retain, restore, migrate, snapshot, reserve, begin, end, consume, restoreSubmission, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
}

// A graph snapshot identity, independent of its display title.
export function annotationGraphId(graph) {
  if (!graph) return '';
  const value = JSON.stringify({
    nodes: graph.nodes.map(node => ({ id: node.id, title: node.title, plan: node.plan, artifacts: (node.artifacts || []).map(({ path, kind }) => ({ path, kind })) })),
    edges: graph.edges.map(({ from, to }) => ({ from, to }))
  });
  const words = [2166136261, 2246822519, 3266489917, 668265263];
  for (let i = 0; i < value.length; i++)
    for (let lane = 0; lane < words.length; lane++) words[lane] = Math.imul(words[lane] ^ value.charCodeAt(i), 16777619 + lane * 2);
  return 'graph-' + words.map(word => (word >>> 0).toString(16).padStart(8, '0')).join('');
}
