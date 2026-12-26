import { ApplicationError } from '../../../shared/contracts/errors.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertKey, resolveExpert } from '../../domain/expert-directory.mjs';
import { backgroundGroups, listBackgroundTasks } from './background-activity.mjs';

const pageBudget = 16000;

function readCursor(cursor, id) {
  if (cursor === undefined) return { skip: 0 };
  if (typeof cursor === 'string' && cursor.length < 2048) {
    let data;
    try { data = JSON.parse(cursor); } catch { /* Invalid cursors use the same error below. */ }
    if (data?.id === id && Number.isSafeInteger(data.before) && data.before > 0 &&
        Number.isSafeInteger(data.skip) && data.skip >= 0 && typeof data.historyVersion === 'string') return data;
  }
  throw new ApplicationError('无效的历史分页位置，请从最新一页开始');
}

// Read backwards, keeping chronological order within a page. A single message
// can exceed the tool budget, so resume inside the same immutable event range.
export async function expertHistory(readTranscriptPage, { profile, worker }, cursor) {
  const id = expertKey(profile.id, worker.sessionId);
  const position = readCursor(cursor, id);
  const page = await readTranscriptPage(profile.id, worker, position);
  if (page.stale) throw new ApplicationError('历史已变化，请从最新一页重新读取');
  const chat = previewMessages(page.events, { includeToolDetails: false })
    .filter(message => message.role === 'assistant' || message.role === 'user');
  const messages = [];
  let skip = position.skip, remaining = pageBudget;
  let next = page.before && { before: page.before, skip: 0 };
  for (let i = chat.length - 1; i >= 0; i--) {
    const { role, text, mainBot, messageId } = chat[i];
    if (skip >= text.length) { skip -= text.length; continue; }
    const end = text.length - skip;
    skip = 0;
    let start = Math.max(0, end - remaining);
    if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
    if (start < end) messages.unshift({ role: mainBot ? 'mainBot' : role, text: text.slice(start, end), messageId,
      ...(start && { earlierPart: true }), ...(end < text.length && { laterPart: true }) });
    remaining -= end - start;
    if (start || (remaining <= 0 && i > 0)) {
      next = { before: page.start + page.events.length, skip: position.skip + pageBudget - remaining };
      break;
    }
  }
  return { id, messages, nextCursor: next ? JSON.stringify({ id, historyVersion: page.historyVersion, ...next }) : null };
}

export function promptProgress(worker, offset) {
  const events = worker.events;
  const last = events.slice(Math.max(offset, events.length - 32)).findLast(packet =>
    ['agent_message_chunk', 'tool_call', 'tool_call_update'].includes(packet.update?.sessionUpdate))?.update;
  if (!last) return '';
  // Some providers use the full shell command, including launch capabilities, as the tool title.
  if (last.sessionUpdate !== 'agent_message_chunk') return [last.kind || '工具调用', last.status].filter(Boolean).join(' · ');
  return String(last.content?.text || '').slice(-300);
}

export function expertTasks(deps, rows, input, jobs) {
  const specific = input.expertId !== undefined || input.role !== undefined;
  const targets = specific ? [resolveExpert(rows, input)] : rows.filter(row => sessionTrustAllTools(row.worker));
  const active = new Map(deps.runner.list().map(task => [expertKey(task.profileId, task.sessionId), task]));
  const groups = specific ? undefined : backgroundGroups(deps.conversations);
  const result = [];
  for (const { profile, worker } of targets) {
    const id = expertKey(profile.id, worker.sessionId);
    const task = active.get(id), job = jobs.get(worker), work = worker.workState || {};
    const tasks = [];
    if (task) {
      const prompt = task.kind === 'prompt' && deps.activePrompt?.(worker);
      const delegated = job && task.taskId === job.record.jobId;
      tasks.push({ type: 'foreground', kind: task.kind, taskId: task.taskId, startedAt: task.startedAt,
        status: delegated && job.stopped ? 'stopping' : task.status,
        source: delegated ? 'mainBot' : 'independent',
        ...(prompt && { text: prompt.text, progress: promptProgress(worker, prompt.offset) }) });
    }
    if (job && !job.task) {
      const { jobId, text, startedAt, status } = job.record;
      tasks.push({ type: 'foreground', kind: 'prompt', source: 'mainBot', taskId: jobId, text, startedAt, status });
    }
    const queued = (command, status) => tasks.push({ type: 'queue', taskId: command.id, status, text: command.text.slice(0, 300) });
    if (work.queueRunning && work.queueRunning.id !== task?.taskId) queued(work.queueRunning, 'starting');
    if (work.queueSteering) queued(work.queueSteering, 'steering');
    for (const command of work.queue || []) queued(command, work.queueEnabled === false ? 'paused' : 'queued');
    for (const { toolCallId, title, status, kind } of listBackgroundTasks(deps, profile.id, worker.sessionId, { activeOnly: true, groups })) {
      tasks.push({ type: 'background', taskId: toolCallId, title, status: status || 'running', kind });
    }
    if (specific || tasks.length) result.push({ id, name: worker.title, account: profile.name,
      capabilities: deps.sessions.capabilities({ profile, worker }), tasks });
  }
  return result;
}
