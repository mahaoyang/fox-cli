import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertIdOf } from '../../domain/expert-directory.mjs';

// Never let a delayed command clear newly submitted work or release a queue
// the user paused again. Keep the captured rows local to this user turn.
function pending(worker) {
  return [...(worker.workState?.queue || []), ...(worker.expertQueue || [])];
}

export function createExpertQueue({ sessions, lifecycle, queueService }, dispatch) {
  function observe(turn, { profile, worker }) {
    if (!queueService || worker.mainBot) return;
    const { revision } = queueService().snapshot(profile.id, worker.sessionId);
    turn.queues.set(worker, { revision, pending: pending(worker) });
  }
  async function execute(turn, item, action, checkTurn) {
    if (!turn) throw new ApplicationError('仅主 Bot 当前轮可控制队列');
    checkTurn();
    const { profile, worker } = item;
    const id = profile.id, sid = worker.sessionId;
    const service = queueService();
    const before = turn.queues.get(worker), items = pending(worker);
    if (!before || lifecycle.isLocked(id, sid) || before.revision !== service.snapshot(id, sid).revision ||
        items.length !== before.pending.length || items.some((row, i) => row !== before.pending[i])) {
      throw new ApplicationError('队列已变化，请用 tasks 重新核对');
    }
    turn.queues.delete(worker);
    let cleared;
    if (action === 'clearQueue') {
      cleared = service.clearPending(id, sid, dispatch.clearPending);
    } else if (action === 'resumeQueue') service.resume(id, sid);
    else service.pause(id, sid);
    await service.saveControl(id, sid);
    checkTurn();
    sessions.check(turn.id, turn.entry, turn);
    if (!sessions.visible(id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('专家会话已变化');
    observe(turn, item);
    return { expertId: expertIdOf(profile, worker), action, cleared, queuePaused: worker.workState?.queueEnabled === false };
  }
  return { observe, execute };
}
