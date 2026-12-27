import { ApplicationError } from '../../../shared/contracts/errors.js';

// Acquire distinct targets in transfer order. A pending structural operation
// may itself be waiting for our first session, so never queue behind it here.
export function withMetadataLocks(lifecycle, targets, commit, { exclusive = false } = {}) {
  const ordered = [...targets].sort((a, b) => a.profileId === b.profileId
    ? a.sessionId.localeCompare(b.sessionId) : a.profileId < b.profileId ? -1 : 1);
  return ordered.reduceRight((next, { profileId, sessionId }) => () => {
    if (lifecycle.isLocked(profileId, sessionId)) throw new ApplicationError('会话正在切换，请稍后重试');
    return exclusive ? lifecycle.exclusive(profileId, next, { sessionId, allowBusy: true })
      : lifecycle.writeSession(profileId, sessionId, next);
  }, commit)();
}
