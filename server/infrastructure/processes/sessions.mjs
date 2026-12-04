import { EventEmitter } from 'node:events';
import { readLines } from '../rpc/read-lines.mjs';

// One manager belongs to one profile. Sessions share its ACP process, while
// RPC IDs, permissions and session state retain their own routing boundaries.
export function createSessionProcesses({ spawn, initialize, dispatch, retired, log, diagnose = () => {}, idleMs = 600000 }) {
  const pool = new EventEmitter(), workers = new Map(), all = new Set(), permissions = new Map(), loads = new Map();
  let sequence = 0, stopped = false, control;
  function worker() {
    if (stopped) throw new Error('会话运行器已停止');
    const child = spawn(), pending = new Map();
    const w = { child, pending, touched: Date.now(), sessions: new Map(), lifecycle: Promise.resolve(), closed: false };
    all.add(w);
    const write = packet => {
      if (w.closed) throw new Error('会话进程已断开');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
    };
    const close = error => {
      if (w.closed) return;
      w.closed = true; all.delete(w);
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
      pending.clear();
      for (const [key, request] of permissions) if (request.worker === w) permissions.delete(key);
      for (const sid of w.sessions.keys()) if (workers.get(sid) === w) { workers.delete(sid); retired(sid); }
      w.sessions.clear();
      if (control === w) control = null;
    };
    w.call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = `fox-${++sequence}`;
      const timer = method === 'session/prompt' ? null : setTimeout(() => {
        pending.delete(id);
        diagnose({ event: 'rpc-timeout', method, timeoutMs: 120000 });
        reject(new Error(`${method} 超时`));
      }, 120000);
      pending.set(id, { resolve, reject, timer, method, sessionId: params.sessionId }); w.touched = Date.now();
      try { write({ id, method, params }); }
      catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
    });
    w.write = write;
    w.close = close;
    readLines(child.stdout, line => {
      let packet; try { packet = JSON.parse(line); } catch { return; }
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return;
      const p = pending.get(String(packet.id));
      if (packet.id != null && (packet.result !== undefined || packet.error)) {
        if (!p) return; // Ignore late responses to locally settled requests.
        pending.delete(String(packet.id)); clearTimeout(p.timer); w.touched = Date.now();
        if (packet.error) {
          diagnose({ event: 'rpc-error', method: p.method, code: packet.error.code, error: packet.error.message || 'ACP 错误' });
          p.reject(new Error(packet.error.message || 'ACP 错误'));
        } else p.resolve(packet.result);
      } else if (packet.id != null) {
        if (packet.method === 'session/request_permission') {
          const key = `permission-${++sequence}`;
          permissions.set(key, { worker: w, id: packet.id, sessionId: packet.params?.sessionId });
          dispatch({ ...packet, id: key });
        } else if (packet.method === '_kiro/openExternalUrl') {
          dispatch(packet); write({ id: packet.id, result: {} });
        } else write({ id: packet.id, error: { code: -32601, message: 'Unsupported client method' } });
      } else dispatch(packet);
    }, error => { close(error); child.kill(); });
    child.once('error', close);
    child.once('exit', (code, signal) => close(new Error(`会话进程已退出 (${signal || code})`)));
    child.stdin.on('error', close);
    log(child);
    w.ready = w.call('initialize', initialize).catch(error => { close(error); child.kill(); throw error; });
    return w;
  }
  async function call(method, params = {}) {
    if (stopped) throw new Error('会话运行器已停止');
    if (method === 'session/load' && workers.has(params.sessionId)) return workers.get(params.sessionId).sessions.get(params.sessionId);
    const accountMethod = method === 'initialize' || method === 'session/new' || method === 'session/load' || method === 'session/delete' || !params.sessionId;
    const w = accountMethod ? (control ||= worker()) : workers.get(params.sessionId);
    if (!w) throw new Error('会话进程已回收，请重新连接会话');
    if (method === 'initialize') return w.ready;
    await w.ready;
    if (method === 'session/cancel') { w.write({ method, params }); return {}; }
    // ACP request IDs and session IDs route simultaneous prompts independently.
    // Keep session lifecycle transitions ordered within the shared ACP process.
    const lifecycleMethod = ['session/new', 'session/load', 'session/close', 'session/delete'].includes(method);
    let result;
    if (lifecycleMethod) {
      const operation = w.lifecycle.then(() => w.call(method, params));
      w.lifecycle = operation.catch(() => {});
      result = await operation;
    } else result = await w.call(method, params);
    if (method === 'session/new' || method === 'session/load') {
      const sid = result.sessionId || params.sessionId;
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
  pool.call = (method, params = {}) => {
    if (method !== 'session/load') return call(method, params);
    const sid = params.sessionId;
    if (loads.has(sid)) return loads.get(sid);
    const task = call(method, params);
    loads.set(sid, task);
    const clear = () => { if (loads.get(sid) === task) loads.delete(sid); };
    task.then(clear, clear);
    return task;
  };
  pool.settleCancelledPrompt = sessionId => {
    let settled = false;
    const candidates = new Set([workers.get(sessionId), ...all].filter(Boolean));
    for (const w of candidates) {
      for (const [id, request] of w.pending) {
        if (request.sessionId !== sessionId) continue;
        if (request.method === 'session/prompt') {
          w.pending.delete(id); clearTimeout(request.timer);
          request.resolve({ stopReason: 'cancelled' }); settled = true;
        } else if (request.method === 'session/compact' || request.method === '_kiro/session/compact') {
          w.pending.delete(id); clearTimeout(request.timer);
          request.resolve({ compacted: false }); settled = true;
        } else if (request.method === 'session/load') {
          w.pending.delete(id); clearTimeout(request.timer);
          request.reject(new Error('会话连接已取消')); settled = true;
        }
      }
    }
    return settled;
  };
  pool.answerPermission = (key, outcome) => {
    const request = permissions.get(key); if (!request) return;
    permissions.delete(key); request.worker.write({ id: request.id, result: { outcome } });
  };
  const reaper = setInterval(() => {
    for (const w of all) if (!w.pending.size && ![...permissions.values()].some(request => request.worker === w) && Date.now() - w.touched > idleMs) w.child.kill();
  }, Math.min(idleMs, 60000));
  reaper.unref();
  pool.kill = (signal = 'SIGTERM') => {
    if (stopped) return;
    stopped = true; clearInterval(reaper);
    for (const w of [...all]) {
      w.close(new Error('会话进程已断开'));
      w.child.kill(signal);
      if (signal !== 'SIGKILL') setTimeout(() => { if (w.child.exitCode == null && w.child.signalCode == null) w.child.kill('SIGKILL'); }, 3000).unref();
    }
    pool.emit('exit');
  };
  return pool;
}
