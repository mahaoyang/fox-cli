import { agentFeatureMethod, agentSessionCapability } from '../../../shared/policies/agent-features.js';

// An isolated ACP worker may have negotiated a newer CLI than its account.
export function sessionInitialization({ acpProcesses, initializations }, id, sid) {
  return acpProcesses?.get(id)?.sessionInitialization?.(sid) ?? initializations?.get(id);
}

export function createSessionDiscovery({ instances, initializations, acpProcesses, conversations, rpc }) {
  function operation(id, name, sessionId) {
    const init = sessionInitialization({ acpProcesses, initializations }, id, sessionId);
    return agentFeatureMethod(init, name, instances.get(id)?.provider, conversations?.get(id)?.get(sessionId)?.session);
  }
  function requireSessionCapability(id, name) {
    if (!agentSessionCapability(initializations.get(id), name)) throw new Error(`当前 CLI 不支持会话 ${name}`);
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
