import { pendingResultError } from './pending-result.mjs';

// JSON-RPC correlation and wire operations; no conversation or permission policy.
export function createRpcChannel({ acpProcesses, pending = new Map(), logRuntime = () => {} }) {
  function rpc(id, method, params, timeout = 120000) {
    const proc = acpProcesses.get(id); if (!proc) return Promise.reject(new Error('当前会话的服务未连接'));
    if (proc.call) { try { return Promise.resolve(proc.call(method, params)); } catch (error) { return Promise.reject(error); } }
    if ([...pending.values()].some(request => request.instanceId === id && request.sessionId === params?.sessionId && request.unconfirmed)) {
      return Promise.reject(new Error('原任务尚未结束，请等待回执或重新连接'));
    }
    const callId = `${id}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return new Promise((resolve, reject) => {
      const timer = method === 'session/prompt' ? null : setTimeout(() => {
        pending.delete(callId);
        logRuntime({ source: 'acp', profileId: id, event: 'rpc-timeout', method, timeoutMs: timeout });
        reject(pendingResultError(method, new Error(`${method} 超时`)));
      }, timeout);
      pending.set(callId, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }, instanceId: id, method, sessionId: params?.sessionId });
      const failed = error => {
        const request = pending.get(callId);
        if (!request) return;
        pending.delete(callId); request.reject(error);
      };
      try {
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method, params }) + '\n', error => { if (error) failed(error); });
      } catch (error) { failed(error); }
    });
  }
  function notify(id, method, params) {
    const proc = acpProcesses.get(id);
    if (!proc) throw new Error('当前会话的服务未连接');
    if (proc.call) { proc.call(method, params).catch(() => {}); return; }
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  function respond(id, requestId, result, error) {
    const proc = acpProcesses.get(id);
    proc?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, ...(error ? { error } : { result }) }) + '\n');
  }
  function receive(id, msg) {
    if (msg.id == null || (msg.result === undefined && !msg.error)) return false;
    const request = pending.get(String(msg.id));
    // A response from one profile must never settle another profile's request.
    if (request?.instanceId === id) {
      pending.delete(String(msg.id));
      if (msg.error) {
        logRuntime({ source: 'acp', profileId: id, event: 'rpc-error', method: request.method, code: msg.error.code, error: msg.error.message || 'ACP 错误' });
        request.reject(Object.assign(new Error(msg.error.message || 'ACP 错误'), { rpcRejected: true }));
      } else request.resolve(msg.result);
    }
    return true;
  }
  function rejectPending(id, error) {
    for (const [key, request] of pending) if (request.instanceId === id) { pending.delete(key); request.reject(pendingResultError(request.method, error)); }
  }
  function settleCancelledPrompt(id, sessionId) {
    let settled = acpProcesses.get(id)?.settleCancelledPrompt?.(sessionId) || false;
    for (const request of pending.values()) {
      if (request.instanceId !== id || request.sessionId !== sessionId) continue;
      const error = pendingResultError(request.method, new Error('提供商未确认停止'));
      if (error.cause && !request.unconfirmed) {
        request.unconfirmed = true;
        request.reject(error);
        settled = true;
      }
    }
    return settled;
  }
  return { rpc, notify, respond, receive, rejectPending, settleCancelledPrompt };
}
