import { EventEmitter } from 'node:events';
import { readLines } from '../rpc/read-lines.mjs';
import { createV2Lifecycle, normalizeV2Initialize, normalizeV2Options } from '../rpc/acp-v2.mjs';
import { pendingResultError } from '../rpc/pending-result.mjs';

// Kiro v1 shares a worker. ACP v2 and process-per-session agy can retire
// a failed session without interrupting sibling conversations.
export function createSessionProcesses({ spawn, initialize, dispatch, retired, log, diagnose = () => {}, idleMs = 600000, acquireBackground, onAutomaticTurn, dismissPermission, prepareSession, sessionSystemPrompt, preferResume = false, isolateSessions = false, rpcTimeoutMs = 120000 }) {
  const pool = new EventEmitter(), workers = new Map(), all = new Set(), permissions = new Map(), loads = new Map();
  let sequence = 0, stopped = false, control;
  function worker() {
    if (stopped) throw new Error('会话运行器已停止');
    const child = spawn(), pending = new Map();
    const w = { child, pending, touched: Date.now(), sessions: new Map(), sessionResources: new Map(), turns: new Map(), lifecycle: Promise.resolve(), closed: false };
    all.add(w);
    const write = packet => {
      if (w.closed) throw new Error('会话进程已断开');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
    };
    const close = (error, outcome) => {
      if (w.closed) return;
      w.closed = true; all.delete(w);
      w.v2?.close(error, outcome);
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(pendingResultError(p.method, error)); }
      pending.clear();
      for (const [key, request] of permissions) if (request.worker === w) { permissions.delete(key); dismissPermission?.(key); }
      for (const sid of w.sessions.keys()) if (workers.get(sid) === w) { workers.delete(sid); retired(sid); }
      for (const release of w.sessionResources.values()) release();
      w.sessionResources.clear();
      w.sessions.clear();
      w.turns.clear();
      if (control === w) control = null;
    };
    w.call = (method, params = {}, limit = rpcTimeoutMs) => new Promise((resolve, reject) => {
      const id = `fox-${++sequence}`;
      const timeoutMs = w.v2 && method === 'session/close' ? 5000 : Math.min(limit, rpcTimeoutMs);
      const timer = method === 'session/prompt' && !w.v2 ? null : setTimeout(() => {
        pending.delete(id);
        diagnose({ event: 'rpc-timeout', method, timeoutMs });
        const error = new Error(`${method} 超时`);
        if (isolateSessions && method === 'session/resume') error.code = 'resume_timeout';
        reject(pendingResultError(method, error));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method, sessionId: params.sessionId }); w.touched = Date.now();
      try { write({ id, method, params }); }
      catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
    });
    w.write = write;
    w.close = close;
    readLines(child.stdout, line => {
      let packet; try { packet = JSON.parse(line); } catch { return; }
      if (w.closed || !packet || typeof packet !== 'object' || Array.isArray(packet)) return;
      const p = pending.get(String(packet.id));
      if (packet.id != null && (packet.result !== undefined || packet.error)) {
        if (!p) return; // Ignore late responses to locally settled requests.
        pending.delete(String(packet.id)); clearTimeout(p.timer); w.touched = Date.now();
        if (packet.error) {
          diagnose({ event: 'rpc-error', method: p.method, code: packet.error.code, error: packet.error.message || 'ACP 错误' });
          p.reject(Object.assign(new Error(packet.error.message || 'ACP 错误'), { rpcCode: packet.error.code, rpcRejected: true }));
        } else {
          if (p.method === 'initialize' && packet.result?.protocolVersion === 2) {
            w.v2 = createV2Lifecycle({ acquireBackground, onAutomaticTurn, dispatch });
          }
          p.resolve(packet.result);
        }
      } else if (packet.id != null) {
        if (packet.method === 'session/request_permission') {
          const key = `permission-${++sequence}`;
          permissions.set(key, { worker: w, id: packet.id, sessionId: packet.params?.sessionId });
          dispatch({ ...packet, id: key, _meta: { fox: { agentManagedCancellation: !!w.v2 } } });
        } else if (packet.method === '_kiro/openExternalUrl') {
          dispatch(packet); write({ id: packet.id, result: {} });
        } else write({ id: packet.id, error: { code: -32601, message: 'Unsupported client method' } });
      } else if (w.v2 && packet.method === '$/cancel_request') {
        for (const [key, request] of permissions) {
          if (request.worker === w && request.id === packet.params?.requestId) pool.answerPermission(key, { outcome: 'cancelled' }, true);
        }
      } else if (w.v2 && packet.method === 'session/update' && packet.params?.sessionId && packet.params?.update) {
        w.touched = Date.now();
        w.v2.update(packet);
      } else {
        const update = packet.method === 'session/update' && packet.params?.update;
        const turn = w.turns.get(packet.params?.sessionId);
        if (turn && update?.sessionUpdate === 'compaction_update' && update.status === 'completed') turn.compacted = true;
        dispatch(packet);
      }
    }, error => { close(error); child.kill(); });
    child.once('error', close);
    child.once('exit', (code, signal) => close(new Error(`会话进程已退出 (${signal || code})`)));
    child.stdin.on('error', close);
    log(child);
    w.ready = w.call('initialize', initialize).catch(error => {
      if (initialize.protocolVersion !== 2 || ![-32602, -32022].includes(error.rpcCode)) throw error;
      const { capabilities, info, ...legacy } = initialize;
      return w.call('initialize', { ...legacy, protocolVersion: 1 });
    }).then(result => {
      if (w.v2) return normalizeV2Initialize(result);
      if (result?.protocolVersion != null && result.protocolVersion !== 1) throw new Error('ACP 协议版本不受支持');
      return result;
    }).catch(error => { close(error); child.kill(); throw error; });
    return w;
  }
  async function call(method, params = {}, resumeTimeoutMs) {
    if (stopped) throw new Error('会话运行器已停止');
    if (method === 'session/load' && workers.has(params.sessionId)) return workers.get(params.sessionId).sessions.get(params.sessionId);
    const accountMethod = method === 'initialize' || method === 'session/new' || method === 'session/load' || method === 'session/delete' || !params.sessionId;
    const attached = workers.get(params.sessionId);
    const controller = accountMethod && !(attached && method === 'session/delete') ? (control ||= worker()) : undefined;
    const opening = method === 'session/new' || method === 'session/load';
    // agy keeps a loading reservation in its front process even after our
    // RPC times out. Claim the front before awaiting initialization so a
    // concurrent open or later retry cannot inherit that reservation.
    if (opening && isolateSessions) control = null;
    if (controller) await controller.ready;
    const w = opening && !isolateSessions && controller.v2 ? worker() : controller || attached;
    if (!w) throw new Error('会话进程已回收，请重新连接会话');
    if (opening) w.dedicated = isolateSessions || w !== controller;
    if (method === 'initialize') return w.ready;
    const initialized = await w.ready;
    if (w.v2 && method === 'session/prompt') return w.v2.prompt(params.sessionId, () => w.call(method, params));
    if (method === 'session/cancel') { w.write({ method, params }); return {}; }
    if ([...w.pending.values()].some(request => request.sessionId === params.sessionId && request.unconfirmed)) {
      throw new Error('原任务尚未结束，请等待回执或重新连接');
    }
    // ACP request IDs and session IDs route simultaneous prompts independently.
    // Keep session lifecycle transitions ordered within the shared ACP process.
    const lifecycleMethod = ['session/new', 'session/load', 'session/close', 'session/delete'].includes(method);
    let wireMethod = method;
    let wireParams = params;
    if (w.v2 && method === 'session/load') {
      wireMethod = 'session/resume';
      wireParams = { ...params, replayFrom: { type: 'start' } };
    }
    if (preferResume && !w.v2 && method === 'session/load' && params.skipHistory && initialized.agentCapabilities?.sessionCapabilities?.resume) wireMethod = 'session/resume';
    let resource;
    if (opening && prepareSession) {
      try { resource = await prepareSession(wireParams, initialized); }
      catch (error) { diagnose({ event: 'session-tool-unavailable', reason: error.code || error.name }); }
      if (resource) wireParams = resource.params;
    }
    if (w.v2 && opening && sessionSystemPrompt && initialized.capabilities?.session?.systemPrompt && !wireParams.systemPrompt) {
      wireParams = { ...wireParams, systemPrompt: { mode: 'append', content: [{ type: 'text', text: sessionSystemPrompt }] } };
    }
    if (w.v2 && method === 'session/set_config_option') {
      wireParams = { ...params, type: typeof params.value === 'boolean' ? 'boolean' : 'id' };
    }
    if (method === 'session/close' || method === 'session/delete') {
      w.sessionResources.get(params.sessionId)?.();
      w.sessionResources.delete(params.sessionId);
    }
    const closingDedicated = w.dedicated && (method === 'session/close' || method === 'session/delete');
    let result;
    try {
      if (lifecycleMethod) {
        const operation = w.lifecycle.then(async () => {
          try {
            const limit = isolateSessions && wireMethod === 'session/resume' ? resumeTimeoutMs : undefined;
            return await w.call(wireMethod, wireParams, limit);
          }
          catch (error) {
            if (w.v2 || method !== 'session/load' || wireMethod !== 'session/resume' || error.rpcCode !== -32601) throw error;
            return w.call('session/load', wireParams);
          }
        });
        w.lifecycle = operation.catch(() => {});
        const opened = await operation;
        // Reject incomplete restores before caching the worker or attaching tools.
        if (method === 'session/load' && isolateSessions) {
          try { pool.validateLoad?.(opened); }
          catch (error) {
            diagnose({ event: 'incomplete-restore', method: wireMethod, sessionId: params.sessionId });
            throw error;
          }
        }
        result = opened;
      } else if (method === 'session/prompt') {
        const turn = {};
        w.turns.set(params.sessionId, turn);
        try {
          result = await w.call(wireMethod, wireParams);
          if (turn.compacted) result = { ...result, compacted: true };
        } finally { if (w.turns.get(params.sessionId) === turn) w.turns.delete(params.sessionId); }
      } else result = await w.call(wireMethod, wireParams);
    } catch (error) {
      resource?.dispose();
      if (!closingDedicated || method !== 'session/close') throw error;
      // Even an unresponsive provider can be closed locally by ending its tree.
      result = {};
    } finally {
      if (closingDedicated || (opening && w.dedicated && !result)) {
        w.close(new Error('会话进程已断开'), closingDedicated ? 'cancelled' : 'failed');
        terminate(w.child, closingDedicated && w.v2 ? 'SIGKILL' : 'SIGTERM');
      }
    }
    if (w.v2 && result?.configOptions) result.configOptions = normalizeV2Options(result.configOptions);
    if (method === 'session/new' || method === 'session/load') {
      const sid = result.sessionId || params.sessionId;
      if (resource) {
        resource.attach(sid);
        w.sessionResources.get(sid)?.();
        w.sessionResources.set(sid, resource.dispose);
        result = { ...result, foxBackgroundTool: true };
      }
      w.sessions.set(sid, result); workers.set(sid, w);
    } else {
      const session = w.sessions.get(params.sessionId);
      if (result?.configOptions && session) session.configOptions = result.configOptions;
      if (method === 'session/close' || method === 'session/delete') {
        w.sessions.delete(params.sessionId); workers.delete(params.sessionId);
        for (const [key, request] of permissions) if (request.sessionId === params.sessionId) permissions.delete(key);
      }
    }
    return result;
  }
  pool.call = (method, params = {}, resumeTimeoutMs) => {
    if (method !== 'session/load') return call(method, params);
    const sid = params.sessionId;
    if (loads.has(sid)) return loads.get(sid);
    const task = call(method, params, resumeTimeoutMs);
    loads.set(sid, task);
    const clear = () => { if (loads.get(sid) === task) loads.delete(sid); };
    task.then(clear, clear);
    return task;
  };
  pool.isolatedPid = id => isolateSessions ? workers.get(id)?.child.pid : undefined;
  pool.listBackgroundTasks = id => workers.get(id)?.v2?.listBackgroundTasks(id) || [];
  pool.settleCancelledPrompt = sessionId => {
    let settled = false;
    const candidates = new Set([workers.get(sessionId), ...all].filter(Boolean));
    for (const w of candidates) {
      if (w.v2?.settleCancelledPrompt(sessionId)) settled = true;
      for (const request of w.pending.values()) {
        if (request.sessionId !== sessionId) continue;
        const error = pendingResultError(request.method, new Error('提供商未确认停止'));
        if (error.cause && !request.unconfirmed) {
          request.unconfirmed = true;
          request.reject(error);
          settled = true;
        }
      }
    }
    return settled;
  };
  pool.answerPermission = (key, outcome, dismiss = false) => {
    const request = permissions.get(key); if (!request) return;
    permissions.delete(key);
    if (dismiss) dismissPermission?.(key);
    request.worker.write({ id: request.id, result: { outcome } });
  };
  const reaper = setInterval(() => {
    for (const w of all) if (!w.pending.size && !w.v2?.busy() && ![...permissions.values()].some(request => request.worker === w) && Date.now() - w.touched > idleMs) w.child.kill();
  }, Math.min(idleMs, 60000));
  reaper.unref();
  function terminate(child, signal) {
    child.kill(signal);
    if (signal !== 'SIGKILL') setTimeout(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL'); }, 3000).unref();
  }
  pool.kill = (signal = 'SIGTERM') => {
    if (stopped) return;
    stopped = true; clearInterval(reaper);
    for (const w of [...all]) {
      w.close(new Error('会话进程已断开'), 'cancelled');
      terminate(w.child, signal);
    }
    pool.emit('exit');
  };
  return pool;
}
