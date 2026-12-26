import { linkedSessionMembers } from '../../domain/conversation-draft.mjs';
import { expertLimits } from '../../../shared/contracts/expert.js';
import { ApplicationError } from '../../../shared/contracts/errors.js';

// Called under the visible session's write lock, including for edits by its manager.
export async function saveSessionTitle({ conversations, saveConversations, publishProfile, publishTitle }, id, entry, value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > expertLimits.title || /[\0\r\n]/.test(title)) throw new ApplicationError(`名称需为 1–${expertLimits.title} 个字符且不能换行`, { status: 400 });
  if (conversations.get(id)?.get(entry.sessionId) !== entry) throw new ApplicationError('会话已变化');
  const members = new Map([[entry, id]]);
  for (const [profileId, member] of linkedSessionMembers(conversations, entry.handoffGroup)) members.set(member, profileId);
  const previous = new Map();
  for (const member of members.keys()) {
    previous.set(member, member.title);
    member.title = title;
  }
  try { await saveConversations(); }
  catch (error) {
    for (const [member, name] of previous) if (member.title === title) member.title = name;
    throw error;
  }
  for (const profileId of new Set(members.values())) publishProfile(profileId);
  publishTitle?.(Array.from(members, ([member, profileId]) => ({ profileId, sessionId: member.sessionId, title })));
  return title;
}
