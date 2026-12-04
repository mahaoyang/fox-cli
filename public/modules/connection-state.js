// A connection intent includes restoring local history before starting the CLI.
// Counts keep overlapping selections from clearing each other's feedback.
const pending = new Map();
export function beginConnection(profileId) {
  pending.set(profileId, (pending.get(profileId) || 0) + 1);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const count = (pending.get(profileId) || 0) - 1;
    if (count > 0) pending.set(profileId, count); else pending.delete(profileId);
  };
}
export function clearConnection(profileId) {
  pending.delete(profileId);
}
export function connectionStatus(profile, status = profile?.status) {
  return pending.has(profile?.id) && !['running', 'login'].includes(status) ? 'connecting' : status;
}
