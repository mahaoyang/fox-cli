import { api } from '../../core/api.js';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';

const pending = new Map();
const keyFor = (profile, session, request) => `${profile}:${session}:${request}`;

export function acceptPromptResult(profile, task) {
  if (task.kind === 'prompt' && task.status !== 'running') {
    pending.get(keyFor(profile, task.sessionId, task.taskId))?.(task);
  }
}

// Release the HTTP connection after submission. Long replies otherwise compete
// with event streams and can block every other action in the window.
export async function runPrompt(profile, data, { request = api, checkMs = 3000 } = {}) {
  const { sessionId, requestId } = data;
  const key = keyFor(profile, sessionId, requestId);
  const base = `/api/instances/${profile}`;
  const query = new URLSearchParams({ sessionId, taskId: requestId });
  let terminal, wake, timer;
  pending.set(key, task => { terminal = task; wake?.(); });
  try {
    let task;
    try {
      const response = await request(`${base}/prompt`, 'POST', { ...data, async: true }, { timeout: 10000 });
      if (!response.task) return response;
      task = response.task;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      // Only check the original task after a lost acknowledgement. Never resubmit.
    }
    let failures = 0;
    while (!terminal && (!task || task.status === 'running')) {
      if (task || failures) {
        await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, checkMs); });
        if (terminal) break;
      }
      // Switching accounts detaches the old event stream.
      try {
        task = await request(`${base}/tasks?${query}`, 'GET', undefined, { timeout: 3000, retry: false });
        failures = 0;
      } catch (error) {
        if (terminal) break;
        if (error instanceof TypeError && ++failures < 3) continue;
        throw new UnconfirmedResultError(error);
      }
    }
    task = terminal || task;
    if (task.status === 'failed') throw new Error(task.error || '回复失败');
    if (task.status === 'unconfirmed') throw new UnconfirmedResultError(task.error?.replace(/^请求结果待核实：/, '') || '请检查会话记录');
    return { result: task.result };
  } finally {
    clearTimeout(timer);
    pending.delete(key);
  }
}
