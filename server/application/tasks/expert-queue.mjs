import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertQueueTarget, uniqueEditTarget } from '../../domain/expert-edit.mjs';

// Never let a delayed command clear newly submitted work or release a queue
// the user paused again. Keep the captured rows local to this user turn.
function pending(worker) {
  return [...(worker.workState?.queue || []), ...(worker.expertQueue || [])];
}

export function createExpertQueue({ sessions, lifecycle, queueService }, dispatch) {
  function capture(message) {
    const target = expertQueueTarget(message, sessions.directory());
    if (!target || !sessionTrustAllTools(target.worker)) return;
    const { profile, worker } = target;
    const { revision } = queueService().snapshot(profile.id, worker.sessionId);
    return { ...target, revision, pending: pending(worker) };
  }
  function permitted(grant, item) {
    if (!grant || grant.worker !== item.worker || grant.title !== item.worker.title ||
        uniqueEditTarget(sessions.directory(), grant.target)?.worker !== item.worker) return;
    const { profile, worker } = item;
    if (lifecycle.isLocked(profile.id, worker.sessionId) || !sessionTrustAllTools(worker)) return;
    const state = queueService().snapshot(profile.id, worker.sessionId);
    const items = pending(worker);
    if (state.revision !== grant.revision || items.length !== grant.pending.length ||
        items.some((row, i) => row !== grant.pending[i])) return;
    return grant.action;
  }
  async function execute(turn, item, action, checkTurn) {
    if (!turn || permitted(turn.queueControl, item) !== action) {
      throw new ApplicationError('需用户本轮点名操作同一队列，队列变化后请重新指定');
    }
    checkTurn();
    const { profile: { id }, worker } = item;
    const sid = worker.sessionId;
    const service = queueService();
    const { expertId } = turn.queueControl;
    delete turn.queueControl;
    let cleared;
    if (action === 'clearQueue') {
      cleared = service.clearPending(id, sid, dispatch.clearPending);
    } else if (action === 'resumeQueue') service.resume(id, sid);
    else service.pause(id, sid);
    await service.saveControl(id, sid);
    checkTurn();
    sessions.check(turn.id, turn.entry, turn);
    if (!sessions.visible(id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('专家会话已变化');
    return { expertId, action, cleared, queuePaused: worker.workState?.queueEnabled === false };
  }
  return { capture, permitted, execute };
}
