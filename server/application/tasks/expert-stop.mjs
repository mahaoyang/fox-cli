import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { independentStopTarget, uniqueEditTarget } from '../../domain/expert-edit.mjs';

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
  function capture(message) {
    const target = independentStopTarget(message, sessions.directory());
    const reply = target && running(target);
    if (reply) return { ...target, ...reply };
  }
  function allowed(grant, worker, taskId) {
    if (!grant || grant.worker !== worker || grant.jobId !== taskId || worker.title !== grant.title ||
        uniqueEditTarget(sessions.directory(), grant.target)?.worker !== worker) return false;
    const live = running(grant);
    return live?.prompt === grant.prompt && live.jobId === taskId;
  }
  function controls(grant, item, task) {
    const canCancel = allowed(grant, item.worker, task.taskId);
    const cancelPolicy = canCancel ? 'authorized' : task.kind !== 'prompt' ? 'unsupported' :
      running(item)?.jobId === task.taskId ? 'requiresUser' : 'unavailable';
    return { canCancel, cancelPolicy };
  }
  async function request(turn, input, checkTurn) {
    const grant = turn.stop;
    const { profile, worker, jobId, expertId } = grant;
    if (input.expertId !== expertId || !allowed(grant, worker, input.jobId)) {
      throw new ApplicationError('独立回复或授权已变化，请用户重新点名');
    }
    checkTurn();
    delete turn.stop;
    await cancelTask(profile.id, worker.sessionId, jobId);
    checkTurn();
    sessions.check(turn.id, turn.entry, turn);
    turn.stopReceipt = grant;
    return status(grant);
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
  return { running, capture, controls, request, status };
}
