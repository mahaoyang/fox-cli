// All mutations share one hierarchical queue. Only structural operations block tasks.
export function createSessionOperations({ validate, acquire = () => () => {} }) {
  const pending = new Map();
  const barriers = new Set();

  function isLocked(profileId, sessionId) {
    return [...barriers].some(operation => operation.profileId === profileId
      && (!sessionId || !operation.sessionId || operation.sessionId === sessionId));
  }

  function isProfileLocked(profileId) {
    return [...barriers].some(operation => operation.profileId === profileId && !operation.sessionId);
  }

  async function run(profileId, sessionId, fn, { allowBusy, blocksTasks }) {
    const key = sessionId ? `${profileId}:${sessionId}` : profileId;
    const previous = sessionId
      ? [pending.get(profileId), pending.get(key)]
      : [...pending].filter(([key]) => key === profileId || key.startsWith(`${profileId}:`)).map(([, task]) => task);
    const task = Promise.all(previous.map(task => Promise.resolve(task).catch(() => {}))).then(async () => {
      validate(profileId, sessionId, allowBusy);
      const release = acquire(profileId, sessionId);
      try { return await fn(); } finally { release(); }
    });
    // Register barriers while waiting too; later storage writes must not hide them.
    const operation = { profileId, sessionId };
    if (blocksTasks) barriers.add(operation);
    pending.set(key, task);
    try {
      return await task;
    } finally {
      barriers.delete(operation);
      if (pending.get(key) === task) pending.delete(key);
    }
  }

  function exclusive(profileId, fn, { allowBusy = false, sessionId } = {}) {
    return run(profileId, sessionId, fn, { allowBusy, blocksTasks: true });
  }

  function writeSession(profileId, sessionId, fn) {
    if (!sessionId) throw new Error('会话不能为空');
    return run(profileId, sessionId, fn, { allowBusy: true, blocksTasks: false });
  }

  return { exclusive, writeSession, isLocked, isProfileLocked, hasProfileOperation: profileId => pending.has(profileId) };
}
