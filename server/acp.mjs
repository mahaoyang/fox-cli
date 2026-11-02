import { appendStoredAcpEvent } from './tool-history.mjs';

const COMPACTION_STATUS = Object.freeze({
  summarization_completed: 'completed',
  summarization_failed: 'failed',
  summarization_cancelled: 'cancelled',
});

// JSON-RPC transport and ACP notification dispatch; lifecycle stays in the server.
export function createAcpTransport({ acpProcesses, pending, permissionRequests, cancellingPrompts, compactWaiters, conversations, publish, logRuntime = () => {} }) {
  function rpc(id, method, params, timeout = 120000) {
    const proc = acpProcesses.get(id); if (!proc) return Promise.reject(new Error('Kiro ACP 未运行'));
    if (proc.call) return proc.call(method, params);
    const callId = `${id}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return new Promise((resolve, reject) => {
      const timer = method === 'session/prompt' ? null : setTimeout(() => {
        pending.delete(callId);
        logRuntime({ source: 'acp', profileId: id, event: 'rpc-timeout', method, timeoutMs: timeout });
        reject(new Error(`${method} 超时`));
      }, timeout);
      pending.set(callId, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }, instanceId: id, method, sessionId: params?.sessionId });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method, params }) + '\n');
    });
  }
  function notify(id, method, params) {
    const proc = acpProcesses.get(id);
    if (!proc) throw new Error('Kiro ACP 未运行');
    if (proc.call) { proc.call(method, params).catch(() => {}); return; }
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  function answerPermission(id, requestId, outcome) {
    permissionRequests.delete(`${id}:${requestId}`);
    if (acpProcesses.get(id)?.answerPermission) return acpProcesses.get(id).answerPermission(requestId, outcome);
    acpProcesses.get(id)?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, result: { outcome } }) + '\n');
  }
  function handleAcpLine(id, line) {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (msg.id != null && (msg.result !== undefined || msg.error)) {
      const p = pending.get(String(msg.id)); if (p) {
        pending.delete(String(msg.id));
        if (msg.error) {
          logRuntime({ source: 'acp', profileId: id, event: 'rpc-error', method: p.method, code: msg.error.code, error: msg.error.message || 'ACP 错误' });
          p.reject(new Error(msg.error.message || 'ACP 错误'));
        } else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'session/update') {
      const packet = msg.params || {};
      const update = packet.update;
      const meta = update?._meta?.fox || update?._meta?.kiro;
      if (!meta?.replay && update?.sessionUpdate === 'session_info_update') {
        const status = COMPACTION_STATUS[meta?.kind];
        if (status) {
          compactWaiters.get(`${id}:${packet.sessionId}`)?.({ status, error: meta.error || meta.message });
        }
      }
      const entry = conversations.get(id)?.get(packet.sessionId);
      if (!entry || entry.archivedAt) return;
      appendStoredAcpEvent(entry.events, packet);
      if (!meta?.replay && meta?.kind === 'summarization_completed' && typeof meta.conversationSummary === 'string' && meta.conversationSummary.trim()) {
        entry.transferCheckpoint = { summary: meta.conversationSummary, eventIndex: entry.events.length };
      }

      if (entry && update?.sessionUpdate === 'config_option_update') {
        entry.session.configOptions = update.configOptions;
      }
      if (!entry.restoring) publish(id, 'acp-update', packet);
      return;
    }
    if (msg.method === 'session/request_permission') {
      if (cancellingPrompts.has(`${id}:${msg.params?.sessionId}`)) {
        answerPermission(id, msg.id, { outcome: 'cancelled' });
        return;
      }
      const entry = conversations.get(id)?.get(msg.params?.sessionId);
      if (entry?.trustAllTools === true) {
        // Approve through the standard ACP options, scoped to this session.
        const options = msg.params?.options || [];
        const allow = options.find(option => option.kind === 'allow_once')
          || options.find(option => option.kind === 'allow_always');
        if (allow) {
          answerPermission(id, msg.id, { outcome: 'selected', optionId: allow.optionId });
          return;
        }
      }
      permissionRequests.set(`${id}:${msg.id}`, {
        instanceId: id, requestId: msg.id, sessionId: msg.params?.sessionId,
      });
      publish(id, 'permission', { id: msg.id, params: msg.params });
      return;
    }
    if (msg.method === '_kiro/openExternalUrl') {
      publish(id, 'external-url', msg.params || {});
      return;
    }
    if (msg.id != null) {
      const proc = acpProcesses.get(id);
      proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unsupported client method: ${msg.method}` } }) + '\n');
    }
  }
  // Kiro may never answer session/prompt after session/cancel; settle it locally.
  function settleCancelledPrompt(id, sessionId) {
    let settled = acpProcesses.get(id)?.settleCancelledPrompt?.(sessionId) || false;
    for (const [key, request] of pending) if (request.instanceId === id && request.method === 'session/prompt' && request.sessionId === sessionId) { pending.delete(key); request.resolve({ stopReason: 'cancelled' }); settled = true; }
    return settled;
  }
  function rejectPending(id, error) {
    for (const key of cancellingPrompts) if (key.startsWith(`${id}:`)) cancellingPrompts.delete(key);
    for (const [key, request] of permissionRequests) if (request.instanceId === id) permissionRequests.delete(key);
    for (const [key, request] of pending) if (request.instanceId === id) { pending.delete(key); request.reject(error); }
  }

  return { rpc, notify, answerPermission, handleAcpLine, rejectPending, settleCancelledPrompt };
}
