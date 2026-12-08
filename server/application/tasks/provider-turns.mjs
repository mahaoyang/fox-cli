// Provider-initiated continuations take the same execution slot as a user reply.
export function createProviderTurnTracker({ keyFor, currentRunner, onSettled }) {
  const waiting = new Map();

  function resume(id, sessionId) {
    const key = keyFor(id, sessionId);
    const turn = waiting.get(key);
    const runner = currentRunner();
    if (!turn || runner.busy(id, sessionId)) return;
    waiting.delete(key);
    if (!turn.isRunning()) return;
    runner.start(id, sessionId, 'prompt', async () => {
      try { return await turn.promise; }
      finally { onSettled(key); }
    });
  }

  function track(id, sessionId, promise, isRunning) {
    const key = keyFor(id, sessionId);
    const turn = { promise, isRunning };
    waiting.set(key, turn);
    const forget = () => { if (waiting.get(key) === turn) waiting.delete(key); };
    void promise.then(forget, forget);
    resume(id, sessionId);
  }

  return { resume, track };
}
