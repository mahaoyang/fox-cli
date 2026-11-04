// Each resource gets its cleanup attempt even if an earlier stage fails.
export function createShutdown({ stages, onError = console.error }) {
  let completion;
  return () => completion ||= (async () => {
    const failures = [];
    for (const [name, close] of stages) {
      try { await close(); }
      catch (error) { failures.push({ name, error }); onError(name, error); }
    }
    return failures;
  })();
}
