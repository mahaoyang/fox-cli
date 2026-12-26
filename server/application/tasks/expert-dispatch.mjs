import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertLimits, expertTaskActive } from '../../../shared/contracts/expert.js';
import { expertKey, expertMessage } from '../../domain/expert-directory.mjs';
import { promptProgress } from './expert-queries.mjs';

const warn = error => console.error('专家任务处理失败', error.message);

// Handles own the request and its lifetime. Only SessionRunner executes it.
// Persist receipts, never replayable commands or capabilities from a past turn.
export function createExpertDispatch(deps) {
  const { sessions, conversations, lifecycle, runner, startAcp, prompt, cancelTask, saveConversations, requestIdle } = deps;
  const active = new Map(), handles = new Map(), recent = new WeakMap();
  let closing = false, cleanup;
  const { visible } = sessions;
  function current(job) {
    const { entry, id, worker, target } = job;
    return handles.get(job.record.jobId) === job && entry.mainBot && visible(id, entry) && visible(target.id, worker) &&
      sessionTrustAllTools(entry) && sessionTrustAllTools(worker) && !worker.mainBot;
  }
  function snapshot(worker, capabilities, record = worker.expertTask) {
    const job = handles.get(record.jobId);
    const result = { role: worker.title, ...record, capabilities };
    if (job?.task) {
      const stopping = job.stopped || deps.cancellingPrompts?.has(deps.promptKey(job.target.id, worker.sessionId));
      result.status = stopping && job.task.status === 'running' ? 'stopping' : job.task.status;
      result.progress = job.offset === undefined ? '' : promptProgress(worker, job.offset);
    } else if (result.status === 'queued') {
      result.position = worker.expertQueue.indexOf(record) + 1;
      result.paused = worker.workState?.queueEnabled === false;
    }
    result.canCancel = !!job && !job.stopped && current(job) && ['queued', 'starting', 'running'].includes(result.status);
    result.canSteer = result.canCancel && result.status === 'running' && capabilities?.steer === true &&
      !capabilities.queueOnly && !lifecycle.isLocked(job.target.id, worker.sessionId) && !!deps.activePrompt?.(worker);
    return result;
  }
  function remember(worker, record) {
    // A later dequeue must not invalidate a wait for the preceding result.
    recent.set(worker, [...(recent.get(worker) || []).slice(1 - expertLimits.queue), record]);
  }
  function receipts(worker, owner) {
    const items = [...(recent.get(worker) || [])];
    const last = worker.expertTask;
    if (last && !expertTaskActive(last.status) && !items.includes(last)) items.unshift(last);
    return items.filter(record => record.owner === owner).slice(-expertLimits.queue).reverse()
      .map(({ jobId, status, text, finishedAt }) => ({ jobId, status, text, finishedAt }));
  }
  function find(worker, jobId, owner) {
    const match = record => record?.jobId === jobId && record.owner === owner;
    if (match(worker.expertTask)) return worker.expertTask;
    return worker.expertQueue?.find(match) || recent.get(worker)?.find(match);
  }
  function wake(job) {
    if (!closing && job.worker.expertQueue?.length && visible(job.target.id, job.worker)) {
      requestIdle(job.target.id, job.worker.sessionId);
    }
  }
  function dequeue(job) {
    const { worker, record } = job;
    worker.expertQueue = worker.expertQueue.filter(row => row !== record);
    if (!worker.expertQueue.length) delete worker.expertQueue;
  }
  function finish(job) {
    const { worker, record } = job;
    record.finishedAt = job.task?.finishedAt ?? Date.now();
    if (active.get(worker) === job) active.delete(worker);
    handles.delete(record.jobId);
    remember(worker, record);
    for (const resolve of job.waiters) resolve();
    wake(job);
  }
  function assertLive(job) {
    if (closing || job.stopped || !current(job)) throw new ApplicationError('任务已撤销');
  }
  function occupied(job) {
    return sessions.occupied(job.target.id, job.worker) || (job.queued && job.worker.workState?.queueEnabled === false);
  }
  function ensureIdle(job) {
    if (occupied(job)) throw new ApplicationError('专家会话正在工作或有待发队列，请稍后再试');
  }
  async function run(job) {
    const { worker, record, target } = job;
    let connecting = false, deferred = false;
    try {
      await saveConversations();
      assertLive(job);
      await lifecycle.exclusive(target.id, () => {
        assertLive(job);
        ensureIdle(job);
        connecting = true;
        return startAcp(target);
      }, { sessionId: worker.sessionId });
      connecting = false;
      assertLive(job);
      ensureIdle(job);
      // A reconnect can replay old messages. Capture only this prompt's output.
      job.task = prompt(target, worker.sessionId, {
        text: job.text, requestId: record.jobId, onPrompt(offset) { job.offset = offset; },
      }, true);
      record.status = job.task.status;
      await job.task.promise;
      if (job.offset !== undefined) {
        const messages = previewMessages(worker.events.slice(job.offset), { includeToolDetails: false });
        const output = messages.filter(m => m.role === 'assistant').map(m => m.text).join('\n');
        record.output = output.slice(-16000);
        if (output.length > 16000) record.truncated = true;
      }
    } catch (error) {
      // A user may acquire the slot while the starting receipt is saved.
      // A connection failure also occurs before submission. Restore its place
      // before pausing so the full queue is visible in the controller event.
      if (job.queued && !job.task && !job.stopped && current(job) && (connecting || occupied(job))) {
        deferred = true;
        active.delete(worker);
        worker.expertTask = job.previous;
        record.status = 'queued';
        delete record.startedAt;
        (worker.expertQueue ||= []).unshift(record);
        if (connecting) deps.queueService().preflightFailed(target.id, worker, error);
        for (const resolve of job.waiters) resolve();
      } else {
        if (!job.task) record.status = job.stopped ? 'cancelled' : 'failed';
        record.error = error.message;
      }
    } finally {
      if (job.task) record.status = job.task.status;
      if (!deferred) finish(job);
      await saveConversations().catch(warn);
    }
  }
  function launch(job) {
    const { worker, record } = job;
    record.status = 'starting';
    record.startedAt = Date.now();
    job.previous = worker.expertTask;
    worker.expertTask = record;
    active.set(worker, job);
    job.done = run(job);
  }
  // Called only by the server queue controller after user work has drained.
  function dispatchQueued(worker) {
    const job = handles.get(worker.expertQueue?.[0]?.jobId);
    if (!job?.ready || job.stopped || job.worker !== worker || active.has(worker) || closing) return;
    if (!current(job)) return void stop(job).catch(warn);
    dequeue(job);
    launch(job);
  }
  async function submit(id, entry, item, input, turn, checkTurn) {
    const { worker, profile: target } = item;
    const text = expertMessage(input.text, expertLimits.task);
    const queued = input.action === 'queue';
    const role = sessions.summary(item);
    if (lifecycle.isLocked(id, entry.sessionId) || lifecycle.isLocked(target.id, worker.sessionId) ||
        (!queued && (active.has(worker) || worker.expertQueue?.length))) throw new ApplicationError('专家或会话正在处理');
    const hold = !turn && input.hold === true;
    if (queued && hold && !role.queuePaused) throw new ApplicationError('队列已恢复，未暂存，请重新确认');
    if (queued && !hold && role.queuePaused) throw new ApplicationError('队列已暂停，未入队。用户点名恢复队列后再派发');
    if (queued && !(hold ? role.canHold : role.canQueue)) throw new ApplicationError('专家队列已满或会话不可用');
    if (!queued && !role.canStart) throw new ApplicationError('专家会话正在工作或有待发队列，请稍后再试');
    const record = { owner: expertKey(id, entry.sessionId), expertId: role.id, jobId: randomUUID(), text: text.slice(0, 300) };
    const job = { id, entry, target, worker, record, turn, queued, text, waiters: new Set() };
    handles.set(record.jobId, job);
    if (!queued) launch(job);
    else {
      Object.assign(record, { status: 'queued', queuedAt: Date.now() });
      (worker.expertQueue ||= []).push(record);
      try {
        await saveConversations();
        checkTurn?.();
        sessions.check(id, entry, turn);
        assertLive(job);
        if ((worker.workState?.queueEnabled === false) !== hold) throw new ApplicationError('队列暂停状态已变化，未发送');
      } catch (error) {
        await stop(job);
        throw error;
      }
      job.ready = true;
      wake(job);
    }
    return snapshot(worker, sessions.capabilities(item), record);
  }
  async function stop(job) {
    job.stopped = true;
    if (!handles.has(job.record.jobId)) return;
    if (job.record.status === 'queued') {
      dequeue(job);
      job.record.status = 'cancelled';
      finish(job);
      return saveConversations().catch(warn);
    }
    if (!job.task) job.record.status = 'stopping';
    if (job.task?.status === 'running' && !job.cancelling) {
      job.cancelling = true;
      try { await cancelTask(job.target.id, job.worker.sessionId, job.record.jobId); }
      finally { job.cancelling = false; }
    }
  }
  function stopMatching(matches) {
    const retiring = [...handles.values()].filter(matches);
    for (const job of retiring) job.stopped = true;
    for (const job of retiring) void stop(job).catch(warn);
  }
  function endTurn(turn, completed) {
    // Release all turn-scoped grants. Only accepted work crosses a normal
    // end_turn, under the same manager session as a panel submission.
    if (completed && !closing) for (const job of handles.values()) {
      if (job.turn === turn && (!job.queued || job.ready) && !job.stopped && current(job)) delete job.turn;
    }
    stopMatching(job => job.turn === turn);
  }
  function clearPending(worker) {
    const pending = (worker.expertQueue || []).map(record => handles.get(record.jobId));
    if (pending.some(job => !job?.ready || job.worker !== worker || !current(job))) {
      throw new ApplicationError('专家队列正在变化，请重新查询');
    }
    // Remove the entire batch before finish can wake the next item.
    delete worker.expertQueue;
    for (const job of pending) {
      job.stopped = true;
      job.record.status = 'cancelled';
      finish(job);
    }
    return pending.length;
  }
  async function sweep() {
    for (const job of handles.values()) {
      const turnLost = job.turn && runner.get(job.id, job.entry.sessionId, job.turn.taskId)?.status !== 'running';
      if (job.stopped || !current(job) || turnLost) await stop(job).catch(warn);
    }
    let dirty = false;
    for (const rows of conversations.values()) for (const entry of rows.values()) {
      if (expertTaskActive(entry.expertTask?.status) && !active.has(entry)) {
        Object.assign(entry.expertTask, { status: 'unconfirmed', finishedAt: Date.now(), error: '服务中断，未自动重发' });
        dirty = true;
      }
      for (const record of entry.expertQueue || []) if (!handles.has(record.jobId)) {
        remember(entry, Object.assign(record, { status: 'cancelled', finishedAt: Date.now(), error: '排队授权已失效，未发送' }));
        dequeue({ worker: entry, record });
        dirty = true;
      }
    }
    if (dirty) await saveConversations();
  }
  function retire(id, sid) {
    stopMatching(job => (job.id === id && job.entry.sessionId === sid) || (job.target.id === id && job.worker.sessionId === sid));
  }
  function shutdown() {
    closing = true;
    clearInterval(cleanup);
    stopMatching(() => true);
  }
  async function settle() { await Promise.allSettled(Array.from(handles.values(), job => job.done)); }
  async function start() {
    await sweep();
    cleanup = setInterval(() => sweep().catch(warn), 30000).unref();
  }
  return { active, handles, snapshot, submit, receipts, clearPending, find, current, stop, dispatchQueued, start, endTurn, retire, shutdown, settle,
    has: worker => active.has(worker) || !!worker.expertQueue?.length, closing: () => closing };
}
