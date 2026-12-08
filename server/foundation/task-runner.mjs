import { randomUUID } from 'node:crypto';
import { ApplicationError, RESULT_UNCONFIRMED } from '../../shared/contracts/errors.js';

// One execution owner per conversation, independent of browser selection or lifetime.
export function createSessionRunner({ onChange = () => {}, acquire = () => () => {}, now = Date.now, retentionMs = 600000, maxResults = 1000 } = {}) {
  const active = new Map(), results = new Map(), profiles = new Map();
  const keyFor = (profileId, sessionId) => `${profileId}:${sessionId}`;
  function prune() {
    const time = now();
    for (const [key, task] of results) {
      if (time - task.finishedAt < retentionMs) break;
      results.delete(key);
    }
    while (results.size > maxResults) results.delete(results.keys().next().value);
  }
  function list(profileId) { return [...(profileId ? profiles.get(profileId)?.values() || [] : active.values())].map(snapshot); }
  function recent(kind) {
    prune();
    return [...results.values()].filter(task => task.kind === kind).map(snapshot);
  }
  function snapshot(task) {
    const { promise, ...data } = task;
    return data;
  }
  function busy(profileId, sessionId) { return sessionId ? active.has(keyFor(profileId, sessionId)) : Boolean(profiles.get(profileId)?.size); }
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
    const release = acquire(profileId, sessionId, kind);
    active.set(key, task);
    if (!profiles.has(profileId)) profiles.set(profileId, new Map());
    profiles.get(profileId).set(sessionId, task);
    task.promise = Promise.resolve().then(() => execute(task)).then(result => {
      task.result = result;
      task.status = result?.stopReason === 'cancelled' || result?.status === 'cancelled' ? 'cancelled'
        : result?.status === 'unconfirmed' ? 'unconfirmed'
        : result?.status === 'failed' ? 'failed' : 'succeeded';
      return result;
    }, error => {
      task.status = error.code === RESULT_UNCONFIRMED ? 'unconfirmed' : 'failed';
      task.error = error.message || String(error);
      throw error;
    }).finally(() => {
      task.finishedAt = now();
      if (active.get(key) === task) {
        active.delete(key);
        const profile = profiles.get(profileId);
        profile.delete(sessionId);
        if (!profile.size) profiles.delete(profileId);
      }
      release();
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
  function wait(profileId, sessionId) { return active.get(keyFor(profileId, sessionId))?.promise.catch(() => {}); }
  async function settle() { await Promise.allSettled([...active.values()].map(task => task.promise)); }
  return { start, get, list, recent, busy, prune, forget, wait, settle };
}
