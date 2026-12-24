import { WORK_TEXT_LIMIT } from '../../../shared/contracts/work-state.js';
import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';

export function createPromptHistoryActions({ store, instances }) {
  return async ({ operation, input, query }) => {
    const profileId = operation === 'GET' ? query.get('profileId') : input.profileId;
    if (!instances.has(profileId)) throw new ApplicationError('账号不存在', { status: 404 });
    const sessionId = operation === 'GET' ? query.get('sessionId') : input.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) throw new ApplicationError('会话不能为空', { status: 400 });
    if (operation === 'GET') return { status: 200, value: { entries: store.list(profileId, sessionId) } };
    if (operation === 'POST') {
      if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > WORK_TEXT_LIMIT) throw new ApplicationError('历史命令内容无效', { status: 400 });
      store.add({ id: randomUUID(), profileId, sessionId: typeof input.sessionId === 'string' ? input.sessionId : null, text: input.text, createdAt: new Date().toISOString() });
    } else if (operation === 'DELETE') {
      if (input.id !== undefined && (typeof input.id !== 'string' || !input.id)) throw new ApplicationError('记录 ID 无效', { status: 400 });
      store.remove(profileId, input.id, sessionId);
    }
    return { status: 200, value: { ok: true } };
  };
}
