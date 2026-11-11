export function createSessionDiscovery({ instances, initializations, rpc }) {
function operation(id, name) {
  return instances.get(id)?.provider && instances.get(id)?.provider !== 'kiro' ? ({ compact: 'session/compact', context: 'session/context', usage: 'account/usage' }[name]) : ({ compact: '_kiro/session/compact', context: '_kiro/session/context', usage: '_kiro/account/getUsage' }[name]);
}
function requireSessionCapability(id, name) {
  const caps = initializations.get(id)?.agentCapabilities;
  if (!(name === 'load' ? caps?.loadSession : caps?.sessionCapabilities?.[name])) throw new Error(`当前 CLI 不支持会话 ${name}`);
}
async function listSavedSessions(id) {
  requireSessionCapability(id, 'list');
  const all = [], seen = new Set(); let cursor;
  do {
    const result = await rpc(id, 'session/list', { ...(cursor ? { cursor } : {}), ...(!instances.get(id)?.provider || instances.get(id)?.provider === 'kiro' ? { _meta: { kiro: { scope: 'user' } } } : {}) });
    all.push(...(result.sessions || []));
    if (result.nextCursor && seen.has(result.nextCursor)) throw new Error('会话列表分页异常');
    if (result.nextCursor) seen.add(result.nextCursor);
    cursor = result.nextCursor;
  } while (cursor);
  return all;
}
  return { operation, requireSessionCapability, listSavedSessions };
}
