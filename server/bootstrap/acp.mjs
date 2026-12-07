import { normalizeKiroPacket } from '../../shared/policies/context-usage/adapters/kiro.js';
import { createRpcChannel } from '../infrastructure/rpc/channel.mjs';
import { createNotificationHandler } from '../application/runtime/notifications.mjs';

// Composition boundary: protocol mechanics and business notifications remain independent.
export function createAcpTransport(deps) {
  const { acpProcesses, permissionRequests, cancellingPrompts } = deps;
  const channel = createRpcChannel(deps);
  function answerPermission(id, requestId, outcome) {
    permissionRequests.delete(`${id}:${requestId}`);
    if (acpProcesses.get(id)?.answerPermission) return acpProcesses.get(id).answerPermission(requestId, outcome);
    channel.respond(id, requestId, { outcome });
  }
  const handleNotification = createNotificationHandler({ ...deps, answerPermission });
  function handleAcpLine(id, line) {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (channel.receive(id, msg)) return;
    if (msg.method === 'session/update' && msg.params?.update?._meta?.kiro) {
      const entry = deps.conversations?.get(id)?.get(msg.params.sessionId);
      const model = entry?.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
      msg.params = normalizeKiroPacket(msg.params, model);
    }
    if (handleNotification(id, msg)) return;
    if (msg.id != null) channel.respond(id, msg.id, undefined, { code: -32601, message: `Unsupported client method: ${msg.method}` });
  }
  function rejectPending(id, error) {
    for (const key of cancellingPrompts) if (key.startsWith(`${id}:`)) cancellingPrompts.delete(key);
    for (const [key, request] of permissionRequests) if (request.instanceId === id) permissionRequests.delete(key);
    channel.rejectPending(id, error);
  }
  return { rpc: channel.rpc, notify: channel.notify, answerPermission, handleAcpLine, rejectPending, settleCancelledPrompt: channel.settleCancelledPrompt };
}
