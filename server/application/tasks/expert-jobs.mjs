import { expertHistory, expertTasks, promptProgress } from './expert-queries.mjs';
import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertLimits, expertTaskActive } from '../../../shared/contracts/expert.js';
import { expertKey, expertMessage, resolveExpert } from '../../domain/expert-directory.mjs';

const warn = error => console.error('专家任务处理失败', error.message);

// A timed-out wait must detach even if the expert keeps working for hours.
function waitForJob(job) {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      job.waiters.delete(finish);
      resolve();
    }
    const timer = setTimeout(finish, 8000).unref();
    job.waiters.add(finish);
  });
}

// This map owns only delegation handles. SessionRunner owns execution and terminal status.
export function createExpertJobs(deps) {
  const { sessions, conversations, lifecycle, runner, startAcp, prompt, steer, cancelTask, saveConversations } = deps;
  const jobs = new Map();
  let closing = false, cleanup;
  const { visible, directory } = sessions;
  function ensureIdle(id, worker) {
    const work = worker.workState;
    // A queue reservation owns the slot before the runner gets the prompt.
    if (lifecycle.sessionBusy(id, worker.sessionId) || work?.queue?.length || work?.queueRunning || work?.queueSteering) {
      throw new ApplicationError('专家会话正在工作或有待发队列，请稍后再试');
    }
  }
  function current(job) {
    const { entry, id, worker, target } = job;
    return jobs.get(worker) === job && entry.mainBot && visible(id, entry) && visible(target.id, worker) &&
      sessionTrustAllTools(entry) && sessionTrustAllTools(worker) && !worker.mainBot;
  }
  function snapshot(worker, capabilities) {
    const job = jobs.get(worker);
    const result = { role: worker.title, ...worker.expertTask, capabilities };
    if (job?.task) {
      result.status = job.stopped && job.task.status === 'running' ? 'stopping' : job.task.status;
      result.progress = promptProgress(worker, job.offset);
    }
    result.canCancel = !!job && !job.stopped && current(job) && ['starting', 'running'].includes(result.status);
    result.canSteer = result.canCancel && result.status === 'running' && capabilities?.steer === true && !!deps.activePrompt(worker);
    return result;
  }
  function assertLive(job) {
    if (closing || job.stopped || !current(job)) throw new ApplicationError('任务已撤销');
  }
  async function run(job, text) {
    const { worker, record, target } = job;
    try {
      await saveConversations();
      assertLive(job);
      await lifecycle.exclusive(target.id, () => {
        assertLive(job);
        ensureIdle(target.id, worker);
        return startAcp(target);
      }, { sessionId: worker.sessionId });
      assertLive(job);
      ensureIdle(target.id, worker);
      job.offset = worker.events.length;
      job.task = prompt(target, worker.sessionId, { text, requestId: record.jobId }, true);
      record.status = job.task.status;
      await job.task.promise;
      const messages = previewMessages(worker.events.slice(job.offset), { includeToolDetails: false });
      const output = messages.filter(m => m.role === 'assistant').map(m => m.text).join('\n');
      record.output = output.slice(-16000);
      if (output.length > 16000) record.truncated = true;
    } catch (error) {
      if (!job.task) record.status = job.stopped ? 'cancelled' : 'failed';
      record.error = error.message;
    } finally {
      if (job.task) record.status = job.task.status;
      record.finishedAt = job.task?.finishedAt ?? Date.now();
      jobs.delete(worker);
      for (const finish of job.waiters) finish();
      await saveConversations().catch(warn);
    }
  }
  async function stop(job) {
    job.stopped = true;
    if (!job.task) job.record.status = 'stopping';
    if (job.task?.status === 'running' && !job.cancelling) {
      job.cancelling = true;
      try { await cancelTask(job.target.id, job.worker.sessionId, job.record.jobId); }
      finally { job.cancelling = false; }
    }
  }
  async function command(id, entry, input, turn, checkTurn) {
    if (closing) throw new ApplicationError('服务正在关闭');
    sessions.check(id, entry, turn);
    const { action, jobId } = input || {};
    const owner = expertKey(id, entry.sessionId);
    if (action === 'list') return Array.from(directory(entry), sessions.summary);
    const rows = [...directory(entry)];
    if (action === 'tasks') return expertTasks(deps, rows, input, jobs);
    if (['start', 'describe', 'history', 'edit'].includes(action)) {
      // The manager can inspect and edit its identity, never delegate to itself.
      const self = input.expertId === 'self' && (action === 'describe' || action === 'edit');
      const item = self ? sessions.self(id, entry) : resolveExpert(rows, input);
      const { worker, profile: target } = item;
      if (action === 'edit') return sessions.edit(item, input, turn, checkTurn);
      if (action === 'history') {
        const page = await expertHistory(deps.readTranscriptPage, item, input.cursor);
        checkTurn?.();
        sessions.check(id, entry, turn);
        if (!visible(target.id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('专家会话已变化');
        return page;
      }
      if (action === 'describe') return { ...sessions.summary(item), description: worker.description || '', workspace: worker.cwd };
      const text = expertMessage(input.text, expertLimits.task);
      if (jobs.has(worker) || lifecycle.isLocked(id, entry.sessionId) || lifecycle.isLocked(target.id, worker.sessionId)) {
        throw new ApplicationError('专家或会话正在处理');
      }
      ensureIdle(target.id, worker);
      const record = worker.expertTask = { owner, jobId: randomUUID(), status: 'starting', startedAt: Date.now(), text: text.slice(0, 300) };
      const job = { id, entry, target, worker, record, turn, waiters: new Set() };
      jobs.set(worker, job);
      job.done = run(job, text);
      return snapshot(worker, sessions.capabilities(item));
    }
    const match = jobId && rows.find(row => row.worker.expertTask?.jobId === jobId && row.worker.expertTask.owner === owner);
    if (!match) throw new ApplicationError('任务不属于当前主 Bot 或已被后续任务替代');
    const { profile, worker } = match;
    if (!sessionTrustAllTools(worker)) throw new ApplicationError('专家会话未开启跳过审核');
    const job = jobs.get(worker);
    if (action === 'wait' && job) await waitForJob(job);
    else if (action === 'cancel' && job) await stop(job);
    else if (action === 'steer') {
      if (job?.task?.status !== 'running' || job.stopped) throw new ApplicationError('专家当前未在回复');
      const state = snapshot(worker, sessions.capabilities(match));
      if (!state.canSteer) throw new ApplicationError(state.capabilities.steer === false
        ? '当前 CLI 不支持主 Bot 插话，请等待任务结束后再派发补充要求'
        : '专家尚未就绪，请先通过 status 查看 canSteer');
      const result = await steer(job.target, { sessionId: worker.sessionId, text: expertMessage(input.text, expertLimits.steer) },
        () => current(job) && !job.stopped && job.task.status === 'running', true);
      if (result.status >= 400) throw new ApplicationError(result.value.error);
    } else if (!['status', 'wait', 'cancel'].includes(action)) throw new ApplicationError('未知专家操作');
    checkTurn?.();
    sessions.check(id, entry, turn);
    if (!visible(profile.id, worker) || !sessionTrustAllTools(worker) || worker.expertTask?.jobId !== jobId) throw new ApplicationError('任务已变化');
    return snapshot(worker, sessions.capabilities(match));
  }
  function endTurn(turn) {
    for (const job of jobs.values()) if (job.turn === turn) void stop(job).catch(warn);
  }
  async function sweep() {
    for (const job of jobs.values()) {
      const turnLost = job.turn && runner.get(job.id, job.entry.sessionId, job.turn.taskId)?.status !== 'running';
      if (job.stopped || !current(job) || turnLost) await stop(job).catch(warn);
    }
    let dirty = false;
    for (const rows of conversations.values()) for (const entry of rows.values()) {
      if (expertTaskActive(entry.expertTask?.status) && !jobs.has(entry)) {
        Object.assign(entry.expertTask, { status: 'unconfirmed', finishedAt: Date.now(), error: '服务中断，未自动重发' });
        dirty = true;
      }
    }
    if (dirty) await saveConversations();
  }
  function retire(id, sid) {
    for (const job of jobs.values()) if ((job.id === id && job.entry.sessionId === sid) ||
      (job.target.id === id && job.worker.sessionId === sid)) void stop(job).catch(warn);
  }
  function shutdown() {
    closing = true;
    clearInterval(cleanup);
    for (const job of jobs.values()) void stop(job).catch(warn);
  }
  async function settle() { await Promise.allSettled(Array.from(jobs.values(), job => job.done)); }
  async function start() {
    await sweep();
    cleanup = setInterval(() => sweep().catch(warn), 30000).unref();
  }
  return { start, command, endTurn, snapshot, has: worker => jobs.has(worker), retire, shutdown, settle };
}
