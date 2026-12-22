import { captureNotificationScope, scopedNotificationError } from './notifications.js';
// Local service transport: coalesce reads and retry only safe queries.
const readRequests = new Map();
export function api(url, method = 'GET', data, { timeout, retry = true, signal } = {}) {
  const scope = captureNotificationScope();
  const scoped = pending => pending.catch(error => { throw scopedNotificationError(error, scope); });
  method = method.toUpperCase();
  const readOnly = method === 'GET' || (method === 'POST' && /\/(?:context|usage|app-update\/check)(?:\?|$)/.test(url));
  const body = data ? JSON.stringify(data) : undefined;
  const key = JSON.stringify([url, method, body, timeout, retry, scope]);
  if (readOnly && !signal && readRequests.has(key)) return readRequests.get(key);
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      let res, value;
      try {
        const limit = timeout ?? (readOnly ? 20000 : undefined);
        const deadline = limit ? AbortSignal.timeout(limit) : undefined;
        const requestSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : signal || deadline;
        res = await fetch(url, { method, headers: data ? { 'content-type': 'application/json' } : {}, body, signal: requestSignal });
        value = await res.json();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
        if (readOnly && retry && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
          continue;
        }
        throw new TypeError(readOnly ? '无法连接本地服务，请检查应用是否运行及连接是否正常' : '与本地服务的连接中断，操作结果尚未确认，请检查结果后再试', { cause: error });
      }
      if (!res.ok) throw Object.assign(new Error(value.error || `HTTP ${res.status}`), { code: value.code, status: res.status });
      return value;
    }
  };
  const pending = scoped(run());
  if (!readOnly || signal) return pending;
  readRequests.set(key, pending);
  const clear = () => { if (readRequests.get(key) === pending) readRequests.delete(key); };
  pending.then(clear, clear);
  return pending;
}
