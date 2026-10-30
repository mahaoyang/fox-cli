import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';

// One execution owner per conversation, independent of browser selection or lifetime.
export function createSessionRunner({ onChange = () => {}, now = Date.now, retentionMs = 600000, maxResults = 1000 } = {}) {
  const active = new Map(), results = new Map();
  const keyFor = (profileId, sessionId) => `${profileId}:${sessionId}`;
  function prune() {
    for (const [key, task] of results) if (now() - task.finishedAt >= retentionMs) results.delete(key);
    while (results.size > maxResults) results.delete(results.keys().next().value);
  }
  function list(profileId) { return [...active.values()].filter(task => !profileId || task.profileId === profileId).map(snapshot); }
  function snapshot(task) {
    const { promise, ...data } = task;
    return data;
  }
  function busy(profileId, sessionId) { return sessionId ? active.has(keyFor(profileId, sessionId)) : [...active.values()].some(task => task.profileId === profileId); }
  function get(profileId, sessionId, taskId) {
    prune();
    const current = active.get(keyFor(profileId, sessionId));
    const task = current?.taskId === taskId ? current : results.get(`${keyFor(profileId, sessionId)}:${taskId}`);
    return task ? snapshot(task) : null;
  }
  function start(profileId, sessionId, kind, execute, { taskId = randomUUID() } = {}) {
    if (typeof taskId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(taskId)) throw new ApplicationError('无效任务编号', { status: 400, code: 'invalid_input' });
    prune();
    const key = keyFor(profileId, sessionId), resultKey = `${key}:${taskId}`;
    const current = active.get(key);
    if (current?.taskId === taskId) {
      if (current.kind !== kind) throw new ApplicationError('任务编号已用于其他操作');
      return current;
    }
    const completed = results.get(resultKey);
    if (completed) {
      if (completed.kind !== kind) throw new ApplicationError('任务编号已用于其他操作');
      return completed;
    }
    if (current) throw new ApplicationError('当前已有任务正在进行');
    const task = { taskId, profileId, sessionId, kind, status: 'running', startedAt: now() };
    active.set(key, task);
    task.promise = Promise.resolve().then(() => execute(task)).then(result => {
      task.result = result;
      task.status = result?.stopReason === 'cancelled' || result?.status === 'cancelled' ? 'cancelled'
        : result?.status === 'unconfirmed' ? 'unconfirmed'
        : result?.status === 'failed' ? 'failed' : 'succeeded';
      return result;
    }, error => {
      task.status = 'failed';
      task.error = error.message || String(error);
      throw error;
    }).finally(() => {
      task.finishedAt = now();
      if (active.get(key) === task) active.delete(key);
      results.set(resultKey, task);
      prune();
      onChange(snapshot(task));
    });
    // Detached operations remain owned here even when their HTTP caller disappears.
    void task.promise.catch(() => {});
    onChange(snapshot(task));
    return task;
  }
  function forget(profileId) {
    if (busy(profileId)) throw new ApplicationError('请先停止当前任务');
    for (const [key, task] of results) if (task.profileId === profileId) results.delete(key);
  }
  return { start, get, list, busy, prune, forget };
}
