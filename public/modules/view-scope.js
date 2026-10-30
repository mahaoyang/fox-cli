// A view can leave and return to the same session while requests are pending.
// Identity alone is insufficient: every navigation invalidates earlier captures.
export function createViewScope(identity) {
  let revision = 0;
  const requests = new Map();
  function capture() {
    const version = revision, owner = identity();
    return () => revision === version && identity() === owner;
  }
  return {
    capture,
    invalidate() { revision++; requests.clear(); },
    latest(channel) {
      const current = capture(), token = {};
      requests.set(channel, token);
      return () => current() && requests.get(channel) === token;
    },
  };
}
