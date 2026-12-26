import { ApplicationError } from '../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../shared/policies/settings.js';

export const expertKey = (id, sid) => encodeURIComponent(id) + '/' + encodeURIComponent(sid);

export function expertSummary({ profile, worker }) {
  return {
    id: expertKey(profile.id, worker.sessionId), name: worker.title, account: profile.name,
    description: (worker.description || '').slice(0, 160), available: sessionTrustAllTools(worker),
  };
}

export function resolveExpert(rows, { expertId, role }) {
  const matches = rows.filter(({ profile, worker }) => expertId
    ? expertKey(profile.id, worker.sessionId) === expertId : role && worker.title === role);
  if (matches.length !== 1) throw new ApplicationError('请通过 list 获取唯一的 expertId，名称不存在或重名');
  if (!sessionTrustAllTools(matches[0].worker)) throw new ApplicationError('专家会话未开启跳过审核');
  return matches[0];
}

export function expertMessage(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) {
    throw new ApplicationError(`请填写 1–${limit} 个字符`, { status: 400 });
  }
  return value.trim();
}

// Copy attached SOPs first. Preserve even unattached drafts for manual recovery.
export function migrateExpertRoles(conversations) {
  let dirty = false;
  for (const rows of conversations.values()) for (const entry of rows.values()) {
    for (const role of entry.expertRoles || []) {
      const worker = conversations.get(role.profileId)?.get(role.sessionId);
      if (worker && worker.expertOwner === role.id && !worker.description) {
        worker.description = [role.instructions, role.sop].filter(Boolean).join('\n\n');
      }
    }
  }
  for (const rows of conversations.values()) for (const entry of rows.values()) {
    if (!entry.expertOwner && !entry.expertRoles) continue;
    delete entry.expertOwner;
    delete entry.expertBorrowed;
    if (entry.expertRoles?.length) entry.legacyExpertRoles = entry.expertRoles;
    delete entry.expertRoles;
    delete entry.expertRevision;
    dirty = true;
  }
  return dirty;
}
