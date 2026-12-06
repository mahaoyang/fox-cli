import { extensions } from '../../../shared/policies/providers.js';

export function createLiveDelivery({
  conversations,
  cancellingPrompts,
  lifecycle,
  runner,
  initializations,
  rpc,
  instances,
}) {
  return async (id, sid, event) => {
    const entry = conversations.get(id)?.get(sid);
    if (!entry || entry.archivedAt || cancellingPrompts.has(`${id}:${sid}`) || lifecycle.isLocked(id, sid))
      return 'pending';
    if (event.delivery === 'unconfirmed') return 'unconfirmed';
    const text = `实时框图事件 #${event.seq}：${JSON.stringify({ type: event.type, payload: event.payload })}。请读取实时信箱，应用调整后 events.ack 确认。`;
    const task = runner.list(id).find((t) => t.sessionId === sid);
    if (task?.kind === 'prompt' && extensions(initializations.get(id)).includes('_session/steer')) {
      const result = await rpc(id, '_session/steer', {
        sessionId: sid,
        message: text,
        prompt: [{ type: 'text', text }],
        messageId: `fox-live-${sid}-${event.seq}`
      });
      if (result?.queued === true) return 'delivered';
      if (result?.queued === false || result?.dropped) return 'pending';
      return 'unconfirmed';
    }
    return 'pending';
  };
}
