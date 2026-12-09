import { agentExecution } from '../../../shared/policies/agent-features.js';

// Task ownership and retry/cancel state live in the application. This binding
// selects the provider's cancellation handshake and steering input format.
export function createProviderTaskProtocol({ rpc, notify }) {
  function cancel(item, id, sessionId, { force = false, timeout, session }) {
    if (agentExecution(item.provider, session).awaitCancellation && !force) return rpc(id, 'session/cancel', { sessionId }, timeout);
    return notify(id, 'session/cancel', { sessionId });
  }

  function steerPayload(item, { sessionId, message, prompt, session }) {
    if (agentExecution(item.provider, session).steerInput === 'blocks') return { sessionId, message, prompt };
    if (prompt.some(block => block.type !== 'text')) return null;
    return { sessionId, message: prompt.map(block => block.text).join(''), prompt };
  }

  function steer(id, method, payload) {
    return rpc(id, method, payload);
  }

  return { cancel, steerPayload, steer };
}
