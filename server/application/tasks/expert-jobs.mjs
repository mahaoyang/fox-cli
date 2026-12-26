import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertLimits, expertTaskActive } from '../../../shared/contracts/expert.js';
import { expertKey, expertMessage, expertSummary, resolveExpert } from '../../domain/expert-directory.mjs';

const warn = error => console.error('专家任务处理失败', error.message);

// This map owns only delegation handles. SessionRunner owns execution and terminal status.
export function createExpertJobs({ sessions, conversations, lifecycle, runner,
  startAcp, prompt, steer, cancelTask, saveConversations }) {
  const jobs = new Map();
  let closing = false, cleanup;
  const { visible, directory } = sessions;
  function current(job) {
    const { entry, id, worker, target } = job;
    return jobs.get(worker) === job && entry.mainBot && visible(id, entry) && visible(target.id, worker) &&
      sessionTrustAllTools(entry) && sessionTrustAllTools(worker) && !worker.mainBot;
  }
  function snapshot(worker) {
    const job = jobs.get(worker);
    const result = { role: worker.title, ...worker.expertTask };
    if (job?.task) {
      result.status = job.stopped && job.task.status === 'running' ? 'stopping' : job.task.status;
      const events = worker.events;
      const last = events.slice(Math.max(job.offset, events.length - 32)).findLast(packet =>
        ['agent_message_chunk', 'tool_call', 'tool_call_update'].includes(packet.update?.sessionUpdate))?.update;
      result.progress = String(last?.title || last?.content?.text || '').slice(-300);
    }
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
        return startAcp(target);
      }, { sessionId: worker.sessionId });
      assertLive(job);
      if (lifecycle.sessionBusy(target.id, worker.sessionId) || worker.workState?.queue?.length) {
        throw new ApplicationError('专家会话正在工作或有待发队列，请稍后再试');
      }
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
  async function command(id, entry, input, turn) {
    if (closing) throw new ApplicationError('服务正在关闭');
    sessions.check(id, entry, turn);
    const { action, jobId } = input || {};
    const owner = expertKey(id, entry.sessionId);
    if (action === 'list') return Array.from(directory(entry), expertSummary);
    const rows = [...directory(entry)];
    if (action === 'start' || action === 'describe') {
      const item = resolveExpert(rows, input);
      const { worker, profile: target } = item;
      if (action === 'describe') return { ...expertSummary(item), description: worker.description || '', workspace: worker.cwd };
      const text = expertMessage(input.text, expertLimits.task);
      if (jobs.has(worker) || lifecycle.isLocked(id, entry.sessionId) || lifecycle.isLocked(target.id, worker.sessionId) ||
          lifecycle.sessionBusy(target.id, worker.sessionId) || worker.workState?.queue?.length) throw new ApplicationError('专家或会话正在处理');
      const record = worker.expertTask = { owner, jobId: randomUUID(), status: 'starting', startedAt: Date.now(), text: text.slice(0, 300) };
      const job = { id, entry, target, worker, record, turn };
      jobs.set(worker, job);
      job.done = run(job, text);
      return snapshot(worker);
    }
    const match = jobId && rows.find(row => row.worker.expertTask?.jobId === jobId && row.worker.expertTask.owner === owner);
    if (!match) throw new ApplicationError('任务不属于当前主 Bot 或已被后续任务替代');
    const { profile, worker } = match;
    const job = jobs.get(worker);
    if (action === 'wait' && job) await Promise.race([job.done, delay(8000, undefined, { ref: false })]);
    else if (action === 'cancel' && job) await stop(job);
    else if (action === 'steer') {
      if (job?.task?.status !== 'running' || job.stopped) throw new ApplicationError('专家当前未在回复');
      const result = await steer(job.target, { sessionId: worker.sessionId, text: expertMessage(input.text, expertLimits.steer) },
        () => current(job) && !job.stopped && job.task.status === 'running', true);
      if (result.status >= 400) throw new ApplicationError(result.value.error);
    } else if (!['status', 'wait', 'cancel'].includes(action)) throw new ApplicationError('未知专家操作');
    sessions.check(id, entry, turn);
    if (!visible(profile.id, worker) || worker.expertTask?.jobId !== jobId) throw new ApplicationError('任务已变化');
    return snapshot(worker);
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
