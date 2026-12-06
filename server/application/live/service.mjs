import { isAbsolute } from 'node:path';
import { LIVE_PROTOCOL as protocol, liveError as fail } from '../../../shared/contracts/live.js';
import { applyLiveOperation } from '../../domain/live.mjs';
import { createLiveStore, liveRequestDigest } from '../../infrastructure/persistence/live.mjs';
import { readLiveObservation } from '../../infrastructure/files/live-observation.mjs';
import { liveContext, storybookLiveContext } from './context.mjs';

export function createLiveService({
  DATA,
  conversations,
  publish,
  deliver = async () => 'pending',
  intervalMs = 1000
}) {
  const store = createLiveStore(DATA);
  const bindings = new Map();
  let disposed = false;
  function available(id, sid) {
    const entry = conversations.get(id)?.get(sid);
    if (!entry || entry.archivedAt) throw fail('会话不存在或已归档', 'session_unavailable', 404);
    return entry;
  }
  function getBinding(id, sid) {
    available(id, sid);
    const key = JSON.stringify([id, sid]);
    if (!bindings.has(key)) bindings.set(key, store.open(id, sid));
    return bindings.get(key);
  }

  function view(binding) {
    const { receipts, ...state } = binding.state;
    return structuredClone(state);
  }
  function commit(binding) {
    store.save(binding);
    publish(binding.id, 'fox-live', { sessionId: binding.sid, ...view(binding) });
  }
  function apply(binding, req) {
    if (!req || req.protocol !== protocol || !/^[\w-]{1,100}$/.test(req.requestId || ''))
      throw fail('需要有效的 protocol 和 requestId');
    if (
      Object.keys(binding.state.receipts).length >= 10000 &&
      !Object.hasOwn(binding.state.receipts, req.requestId)
    )
      throw fail('会话协议请求达到 10000 条上限，请创建后续会话');
    const digest = liveRequestDigest(req);
    const previous = Object.hasOwn(binding.state.receipts, req.requestId)
      ? binding.state.receipts[req.requestId]
      : null;
    if (previous) {
      if (previous.digest !== digest) throw fail('requestId 已用于其他请求');
      return previous.response;
    }
    const original = binding.state;
    binding.state = structuredClone(original);
    let response;
    try {
      applyLiveOperation(binding.state, req, { isAbsolutePath: isAbsolute, at: new Date().toISOString() });
      const s = binding.state;
      response = { protocol, requestId: req.requestId, ok: true, revision: s.revision };
    } catch (error) {
      binding.state = original;
      response = {
        protocol,
        requestId: req.requestId,
        ok: false,
        code: error.code || 'invalid_request',
        error: error.message,
        revision: original.revision
      };
    }
    Object.defineProperty(binding.state.receipts, req.requestId, {
      value: { digest, response },
      enumerable: true,
      configurable: true,
      writable: true
    });
    commit(binding);
    return response;
  }
  async function recordEvent(binding, type, payload) {
    const event = {
      seq: binding.state.seq + 1,
      type,
      payload,
      at: new Date().toISOString(),
      delivery: 'pending'
    };
    if (binding.state.events.length >= 2000)
      binding.state.events = binding.state.events.filter((item) => item.delivery !== 'processed');
    if (binding.state.events.length >= 2000) throw fail('待处理事件达到上限，请先处理已有事件');
    binding.state.seq = event.seq;
    binding.state.events.push(event);
    store.event(binding, event);
    binding.state.revision++;
    commit(binding);
    try {
      event.delivery = await deliver(binding.id, binding.sid, event);
    } catch {
      event.delivery = 'unconfirmed';
    }
    // Deletion/disposal may happen while delivery is awaiting the provider.
    if (disposed || bindings.get(JSON.stringify([binding.id, binding.sid])) !== binding)
      return undefined;
    const entry = conversations.get(binding.id)?.get(binding.sid);
    if (!entry || entry.archivedAt) return undefined;
    // A concurrent mailbox acknowledgement is authoritative.
    const current = binding.state.events.find((item) => item.seq === event.seq);
    if (current && current.delivery !== 'processed') current.delivery = event.delivery;
    binding.state.revision++;
    commit(binding);
    return current;
  }
  function scan(binding) {
    try {
      available(binding.id, binding.sid);
    } catch {
      return;
    }
    for (const name of store.pending(binding)) {
      try {
        const req = store.readRequest(binding, name);
        if (name !== `${req.requestId}.json`) throw fail('文件名必须匹配 requestId');
        store.respond(binding, name, apply(binding, req));
      } catch (error) {
        store.respond(binding, name, { protocol, ok: false, error: error.message });
      }
    }
    let changed = false;
    for (const watch of binding.state.watches.filter((watch) => watch.active)) {
      const node = binding.state.graph?.nodes.find((node) => node.id === watch.nodeId);
      if (!node) continue;
      const { observation, artifacts } = readLiveObservation(watch, node);
      if (JSON.stringify(node.artifacts) !== JSON.stringify(artifacts)) changed = true;
      node.artifacts = artifacts;
      if (JSON.stringify(node.observation) !== JSON.stringify(observation)) {
        const terminal =
          ['done', 'error', 'cancelled'].includes(observation.status) &&
          node.observation?.status !== observation.status;
        node.observation = observation;
        changed = true;
        if (terminal)
          void recordEvent(binding, 'watch.terminal', {
            nodeId: node.id,
            watchId: watch.watchId,
            observation
          }).catch((error) => publish(binding.id, 'log', { text: error.message }));
      }
    }
    if (changed) {
      binding.state.revision++;
      commit(binding);
    }
  }
  // Restore only known live bindings; deleted/archived sessions never restart delivery.
  for (const meta of store.owners()) {
    try {
      getBinding(meta.id, meta.sid);
    } catch {
      /* unavailable owner */
    }
  }
  const timer = setInterval(() => {
    for (const binding of bindings.values()) {
      try {
        scan(binding);
      } catch (error) {
        publish(binding.id, 'log', { text: `实时框图：${error.message}` });
      }
    }
  }, intervalMs);
  timer.unref();
  return {
    directory: (id, sid) => getBinding(id, sid).dir,
    snapshot: (id, sid) => view(getBinding(id, sid)),
    request: (id, sid, req) => apply(getBinding(id, sid), req),
    annotate: (id, sid, payload) => {
      const binding = getBinding(id, sid);
      if (!binding.state.graph?.nodes.some((node) => node.id === payload.nodeId)) throw fail('节点不存在');
      if (!String(payload.instruction || '').trim() || String(payload.instruction).length > 2000)
        throw fail('批注需要 1–2000 字');
      return recordEvent(binding, 'user.annotation', payload);
    },
    context: (id, sid, kind) => (kind === 'storybook' ? storybookLiveContext : liveContext)(getBinding(id, sid).dir),
    scan: () => {
      for (const binding of bindings.values()) scan(binding);
    },
    remove: (id, sid) => {
      if (conversations.get(id)?.has(sid)) throw fail('请先永久删除会话');
      bindings.delete(JSON.stringify([id, sid]));
      store.remove(id, sid);
    },
    dispose: () => { disposed = true; clearInterval(timer); bindings.clear(); }
  };
}
