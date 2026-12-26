import { ApplicationError } from '../../../shared/contracts/errors.js';
import { expertLimits } from '../../../shared/contracts/expert.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertKey, expertSummary, migrateExpertRoles } from '../../domain/expert-directory.mjs';
import { actionResult } from '../result.mjs';

// Session metadata is authoritative. The directory never creates, adopts or removes a session.
export function createExpertSessions({ instances, conversations, lifecycle, saveConversations, publishProfile, publishMain }) {
  let switching = false, generation = 0;
  const visible = (id, entry) => entry && !entry.archivedAt && !entry.handoffBackground &&
    instances.has(id) && !instances.get(id).archived && conversations.get(id)?.get(entry.sessionId) === entry;
  function* directory(exclude) {
    for (const [id, rows] of conversations) for (const worker of rows.values()) {
      if (worker !== exclude && visible(id, worker)) yield { profile: instances.get(id), worker };
    }
  }
  function mainBot() {
    for (const { profile, worker } of directory()) {
      if (worker.mainBot) return { profileId: profile.id, sessionId: worker.sessionId };
    }
    return null;
  }
  function mainChanged() { publishMain(mainBot()); }
  function check(id, entry, turn) {
    if (switching || !visible(id, entry) || !entry.mainBot || !sessionTrustAllTools(entry)) {
      throw new ApplicationError('仅当前主 Bot 可以调度专家');
    }
    if (turn && turn.generation !== generation) throw new ApplicationError('主 Bot 已切换，本轮权限已失效');
  }
  function view(id, entry, jobs) {
    if (!visible(id, entry)) throw new ApplicationError('会话不可用');
    const roles = [];
    if (entry.mainBot) for (const item of directory(entry)) {
      const { worker, profile } = item;
      const lastJob = worker.expertTask?.owner === expertKey(id, entry.sessionId) ? jobs.snapshot(worker) : undefined;
      roles.push({ ...expertSummary(item), profileId: profile.id, sessionId: worker.sessionId, lastJob });
    }
    return { mainBot: !!entry.mainBot, description: entry.description || '', roles };
  }
  async function saveDescription(id, entry, { description, previous }) {
    if (description.length > expertLimits.description || description.includes('\0')) {
      throw new ApplicationError(`说明最多 ${expertLimits.description} 个字符`);
    }
    await lifecycle.writeSession(id, entry.sessionId, async () => {
      if (!visible(id, entry)) throw new ApplicationError('会话不可用');
      const before = entry.description;
      if (previous !== undefined && previous !== (before || '')) throw new ApplicationError('说明已更新，请重新打开');
      entry.description = description;
      try { await saveConversations(); }
      catch (error) { entry.description = before; throw error; }
    });
  }
  async function setMain(id, entry, enabled, jobs) {
    if (typeof enabled !== 'boolean') throw new ApplicationError('请选择主 Bot 或编辑说明');
    if (switching) throw new ApplicationError('正在切换主 Bot');
    if (!!entry.mainBot === enabled) return;
    if (enabled && !sessionTrustAllTools(entry)) throw new ApplicationError('主 Bot 需要开启跳过审核');
    const old = mainBot();
    const previous = old && conversations.get(old.profileId).get(old.sessionId);
    const targets = [{ profileId: id, sessionId: entry.sessionId }];
    if (old && previous !== entry) targets.push(old);
    targets.sort((a, b) => a.profileId === b.profileId ? a.sessionId.localeCompare(b.sessionId) : a.profileId < b.profileId ? -1 : 1);
    // Use the same lock order as transfers. Both flags land in one checkpoint.
    async function commit() {
      if (!visible(id, entry) || (old && !visible(old.profileId, previous))) throw new ApplicationError('会话已变化，请重试');
      if (jobs.has(entry)) throw new ApplicationError('请先停止该会话的专家任务');
      if (previous) delete previous.mainBot;
      if (enabled) entry.mainBot = true;
      try { await saveConversations(); }
      catch (error) {
        delete entry.mainBot;
        if (previous) previous.mainBot = true;
        throw error;
      }
      generation++;
      if (old) jobs.retire(old.profileId, old.sessionId);
      mainChanged();
      for (const profileId of new Set(targets.map(target => target.profileId))) publishProfile(profileId);
    }
    const locked = targets.reduceRight((next, { profileId, sessionId }) => () => {
      // A queued profile operation may itself be waiting for the first session.
      if (lifecycle.isLocked(profileId, sessionId)) throw new ApplicationError('会话正在切换，请稍后重试');
      return lifecycle.exclusive(profileId, next, { sessionId, allowBusy: true });
    }, commit);
    switching = true;
    try { await locked(); } finally { switching = false; }
  }
  async function configure(id, entry, input, jobs) {
    if (!visible(id, entry)) throw new ApplicationError('会话不可用');
    if (typeof input.description === 'string') await saveDescription(id, entry, input);
    else await setMain(id, entry, input.mainBot, jobs);
    return view(id, entry, jobs);
  }
  async function recover() {
    let dirty = migrateExpertRoles(conversations), main;
    for (const [id, rows] of conversations) for (const entry of rows.values()) {
      if (!entry.mainBot) continue;
      if (main || !visible(id, entry) || !sessionTrustAllTools(entry)) { delete entry.mainBot; dirty = true; }
      else main = entry;
    }
    if (dirty) await saveConversations();
  }
  return { visible, directory, mainBot, mainChanged, check, view, configure, recover, generation: () => generation };
}

export function createExpertActions({ expertSessions, expertJobs, conversations }) {
  return async ({ operation, id, input }) => {
    if (!['read-experts', 'configure-experts', 'command-expert'].includes(operation)) return;
    if (typeof input?.sessionId !== 'string' || !input.sessionId.trim()) {
      throw new ApplicationError('请指定会话', { status: 400, code: 'invalid_input' });
    }
    const entry = conversations.get(id)?.get(input.sessionId);
    if (operation === 'read-experts') return actionResult(200, expertSessions.view(id, entry, expertJobs));
    if (operation === 'configure-experts') return actionResult(200, await expertSessions.configure(id, entry, input, expertJobs));
    return actionResult(200, await expertJobs.command(id, entry, input));
  };
}
