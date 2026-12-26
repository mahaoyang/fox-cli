import { ApplicationError } from '../../shared/contracts/errors.js';
import { resolveAgentCapabilities } from '../../shared/policies/agent-features.js';
import { effortOption } from '../../shared/policies/reasoning.js';
import { modelChoices } from '../../shared/policies/config-options.js';
import { providers } from '../../shared/policies/providers.js';
import { sessionTrustAllTools } from '../../shared/policies/settings.js';

export const expertKey = (id, sid) => encodeURIComponent(id) + '/' + encodeURIComponent(sid);

export const expertIdOf = (profile, worker) => worker.mainBot ? 'self' : expertKey(profile.id, worker.sessionId);

// A scheduling policy, separate from protocol support. Reasoning effort
// describes the current setting and is never used to rank models.
export function expertModel(worker) {
  const options = worker.session?.configOptions || [];
  const selected = options.find(o => o.id === 'model')?.currentValue || worker.settings?.model;
  const choice = modelChoices(options).find(o => o.value === selected);
  const model = choice?.resolvedModel || selected;
  const effort = effortOption(options)?.currentValue || worker.settings?.reasoningEffort;
  const queueOnly = [model, selected, choice?.name].some(value => typeof value === 'string' &&
    /(?:^|[^a-z0-9])(?:luna|haiku|mini|nano|flash[-_ ]?lite)(?=$|[^a-z])/i.test(value));
  return { model, effort, queueOnly };
}

// Expose only normalized features, never raw initialization or model metadata.
export function expertCapabilities({ profile, worker }, init) {
  const provider = profile.provider || 'kiro';
  const { client, operations, expertSteer, prompt, backgroundLaunch } = resolveAgentCapabilities(init, provider, worker.session);
  const cli = providers[client]?.binary || client;
  const identity = { provider, client, cli, ...(profile.simulation && { simulation: true }) };
  if (!init?.agentCapabilities) return { ...identity, connected: false, steer: null, ...expertModel(worker) };
  return {
    ...identity, connected: true, steer: expertSteer, ...expertModel(worker), userSteer: !!operations.steer,
    compact: !!operations.compact, context: !!operations.context, image: prompt.image, audio: prompt.audio,
    background: profile.simulation ? false : backgroundLaunch ?? 'native',
  };
}

export function expertSummary({ profile, worker }, capabilities) {
  const available = sessionTrustAllTools(worker);
  return {
    id: expertIdOf(profile, worker), name: worker.title, account: profile.name,
    description: available ? (worker.description || '').slice(0, 160) : '', available, capabilities,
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
