// One server-side edit lease per session. Failed saves keep their lease until
// a retry succeeds, another edit takes over, or the session is removed.
export function createQueueEdits({ client, report, onError }) {
  const leases = new Map();

  function release(key) {
    clearInterval(leases.get(key)?.timer);
    leases.delete(key);
  }

  function discard(profileId, sessionId) {
    for (const key of leases.keys()) {
      if (sessionId ? key === `${profileId}:${sessionId}` : key.startsWith(`${profileId}:`)) release(key);
    }
  }

  async function begin(item, entry) {
    const sessionId = item.sessionId, key = `${item.id}:${sessionId}`, token = crypto.randomUUID();
    const previous = leases.get(key);
    const lease = { token, retry: false };
    const current = () => leases.get(key) === lease;
    release(key);
    leases.set(key, lease);
    try { await client.pause(item, sessionId, 'editing', entry?.id, token); }
    catch (error) {
      if (current()) {
        release(key);
        if (previous?.retry) {
          leases.set(key, previous);
          previous.renew();
        }
        onError(error);
      }
      return null;
    }
    if (!current()) return null;
    lease.renew = () => {
      lease.timer = setInterval(() => client.renewEditing(item, sessionId, entry?.id, token).catch(() => {}), 30_000);
    };
    lease.renew();
    return async failure => {
      if (!current()) return;
      try {
        if (failure) await client.pause(item, sessionId);
        await finish(key, item, sessionId, lease);
        if (failure) report(key, `队列编辑未保存：${failure.message}`);
      } catch (error) {
        if (!current()) return;
        lease.retry = true;
        report(key, `队列编辑未保存，点击继续可重试：${error.message}`);
      }
    };
  }

  async function finish(key, item, sessionId, lease) {
    // A renewal queued behind finish-edit would re-acquire the released lock.
    if (leases.get(key) !== lease) return;
    clearInterval(lease.timer);
    try { await client.finishEditing(item, sessionId, lease.token); }
    catch (error) {
      if (leases.get(key) === lease) lease.renew();
      throw error;
    }
    if (leases.get(key) === lease) release(key);
  }

  async function resume(item, sessionId) {
    const key = `${item.id}:${sessionId}`, lease = leases.get(key);
    if (lease?.retry) await finish(key, item, sessionId, lease);
    await client.resume(item, sessionId);
  }

  return { begin, resume, discard };
}
