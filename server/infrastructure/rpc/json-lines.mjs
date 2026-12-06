import { readLines } from './read-lines.mjs';
import { pendingResultError } from './pending-result.mjs';

// App-server owns its own wire format. No ACP envelopes or headers on this transport.
export function createJsonLines(child, onMessage, { jsonrpc = false } = {}) {
  const pending = new Map(); let sequence = 0, closed;
  const write = message => {
    if (closed || child.stdin.destroyed) throw closed || new Error('CLI 输入通道已关闭');
    child.stdin.write(JSON.stringify(jsonrpc ? { jsonrpc: '2.0', ...message } : message) + '\n');
  };
  const close = error => {
    if (closed) return;
    closed = error;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(pendingResultError(p.method, error)); }
    pending.clear();
  };
  readLines(child.stdout, line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const p = message.id != null && (message.result !== undefined || message.error) && pending.get(String(message.id));
    if (p) {
      pending.delete(String(message.id)); clearTimeout(p.timer);
      message.error ? p.reject(Object.assign(new Error(message.error.message || 'Codex RPC 失败'), { rpcRejected: true })) : p.resolve(message.result);
    } else onMessage(message);
  }, error => { close(error); child.kill(); });
  child.once('error', close);
  child.once('exit', (code, signal) => close(new Error(`Codex 已断开 (${signal || code})`)));
  child.stdin.on('error', close);
  return {
    request(method, params = {}, timeout = 30000) {
      if (closed) return Promise.reject(closed);
      const id = String(++sequence);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(pendingResultError(method, new Error(`Codex ${method} 超时`))); }, timeout);
        pending.set(id, { resolve, reject, timer, method });
        try { write({ id, method, params }); } catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
      });
    },
    notify(method, params = {}) { write({ method, params }); },
    respond(id, result) { write({ id, result }); },
    reject(id, message) { write({ id, error: { code: -32601, message } }); },
    close,
  };
}
