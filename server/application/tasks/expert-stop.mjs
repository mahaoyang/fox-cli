import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertIdOf } from '../../domain/expert-directory.mjs';

// An independent reply never becomes a delegation. Bind a one-shot cancellation
// to both the running task and its live prompt, not just the reusable session.
export function createIndependentStop(deps, jobs) {
  const { sessions, runner, cancelTask, activePrompt, cancellingPrompts, promptKey } = deps;
  function running({ profile, worker }) {
    if (!sessions.visible(profile.id, worker) || !sessionTrustAllTools(worker) || worker.mainBot ||
        jobs.has(worker) || cancellingPrompts?.has(promptKey(profile.id, worker.sessionId))) return;
    const prompt = activePrompt?.(worker);
    if (!prompt) return;
    const task = runner.list(profile.id).find(t => t.sessionId === worker.sessionId);
    if (task?.kind === 'prompt' && task.status === 'running') return { prompt, jobId: task.taskId };
  }
  function observe(turn, item) {
    const live = running(item);
    if (turn) {
      if (live) turn.replies.set(item.worker, live);
      else turn.replies.delete(item.worker);
    }
    return live;
  }
  function controls(turn, item, task) {
    const canCancel = task.kind === 'prompt' && observe(turn, item)?.jobId === task.taskId;
    return { canCancel, cancelPolicy: canCancel ? 'independent' : task.kind === 'prompt' ? 'unavailable' : 'unsupported' };
  }
  async function request(turn, item, { expertId, jobId }, checkTurn) {
    const { profile, worker } = item;
    const seen = turn.replies.get(worker), live = running(item);
    if (!seen || !live || expertId !== expertIdOf(profile, worker) || seen.jobId !== jobId || seen.prompt !== live.prompt || live.jobId !== jobId) {
      throw new ApplicationError('独立回复已变化，请用 tasks 重新核对');
    }
    checkTurn();
    turn.replies.delete(worker);
    await cancelTask(profile.id, worker.sessionId, jobId);
    checkTurn();
    sessions.check(turn.id, turn.entry, turn);
    const receipt = { ...item, ...live, expertId };
    turn.stopReceipts.set(JSON.stringify([expertId, jobId]), receipt);
    return status(receipt);
  }
  function lookup(turn, { expertId, jobId }) {
    const matches = [...turn.stopReceipts.values()].filter(r => r.jobId === jobId && (!expertId || r.expertId === expertId));
    if (matches.length > 1) throw new ApplicationError('任务编号重复，请提供 expertId');
    if (matches.length) return status(matches[0]);
  }
  function status({ profile, worker, jobId, expertId, prompt }) {
    if (!sessions.visible(profile.id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('专家会话已变化');
    const task = runner.get(profile.id, worker.sessionId, jobId);
    const stopping = task?.status === 'running' && activePrompt(worker) === prompt;
    const result = task?.status === 'running' ? (stopping ? 'stopping' : 'unconfirmed') : task?.status;
    const capabilities = sessions.capabilities({ profile, worker });
    return { expertId, jobId, source: 'independent', canSteer: false, canCancel: false,
      status: result ?? 'unconfirmed', capabilities };
  }
  return { running, observe, controls, request, lookup };
}
