import { saveSessionTitle } from './session-title.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { expertLimits, expertTaskActive } from '../../../shared/contracts/expert.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertCapabilities, expertIdOf, expertKey, expertSummary, migrateExpertRoles } from '../../domain/expert-directory.mjs';
import { sessionInitialization } from '../connections/discovery.mjs';
import { actionResult } from '../result.mjs';

// Session metadata is authoritative. The directory never creates, adopts or removes a session.
export function createExpertSessions({ instances, conversations, lifecycle, saveConversations, publishProfile, publishMain, publishTitle, acpProcesses, initializations, starts }) {
  let switching = false, generation = 0;
  const visible = (id, entry) => entry && !entry.archivedAt && !entry.handoffBackground &&
    instances.has(id) && !instances.get(id).archived && conversations.get(id)?.get(entry.sessionId) === entry;
  function* directory(exclude) {
    for (const [id, rows] of conversations) for (const worker of rows.values()) {
      if (worker !== exclude && visible(id, worker)) yield { profile: instances.get(id), worker };
    }
  }
  function self(id, entry) { return { profile: instances.get(id), worker: entry }; }
  function capabilities(item) {
    const { profile: { id }, worker } = item;
    const connected = !worker.disconnected && acpProcesses?.has(id) && !starts?.has(id);
    const init = connected ? sessionInitialization({ acpProcesses, initializations }, id, worker.sessionId) : undefined;
    return expertCapabilities(item, init);
  }
  function occupied(id, worker) {
    const work = worker.workState;
    // A queue reservation owns the slot before the runner gets the prompt.
    return Boolean(work?.queue?.length || work?.queueRunning || work?.queueSteering || lifecycle.sessionBusy?.(id, worker.sessionId));
  }
  function summary(item) {
    const { profile, worker } = item;
    const role = expertSummary(item, capabilities(item));
    const unavailable = !role.available ? '未开启跳过审核' : worker.mainBot ? '主会话' :
      lifecycle.isLocked(profile.id, worker.sessionId) ? '会话正在切换' : undefined;
    const queuePaused = role.available && worker.workState?.queueEnabled === false;
    const hasRoom = !unavailable && (worker.expertQueue?.length || 0) < expertLimits.queue;
    const blocked = unavailable || (worker.expertQueue?.length ? '已有排队委派' :
      expertTaskActive(worker.expertTask?.status) ? '已有委派' :
      occupied(profile.id, worker) ? '正在工作或有待发队列' : undefined);
    return { ...role, canQueue: hasRoom && !queuePaused,
      ...(queuePaused && { queuePaused, queuePauseReason: worker.workState.queuePauseReason || 'paused', canHold: hasRoom }),
      canStart: !blocked, ...(blocked && { blocked }) };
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
      const role = jobs.summary(item, { panel: true });
      const lastJob = role.available && worker.expertTask?.owner === expertKey(id, entry.sessionId) ? jobs.snapshot(worker, role.capabilities) : undefined;
      const queued = role.available ? (worker.expertQueue || []).filter(record => record.owner === expertKey(id, entry.sessionId)) : [];
      roles.push({ ...role, queued, profileId: profile.id, sessionId: worker.sessionId, lastJob });
    }
    return { mainBot: !!entry.mainBot, description: entry.description || '', roles };
  }
  async function saveDescription(id, entry, { description, previous }, checkWrite = () => {}) {
    if (description.length > expertLimits.description || description.includes('\0')) {
      throw new ApplicationError(`说明最多 ${expertLimits.description} 个字符`);
    }
    await lifecycle.writeSession(id, entry.sessionId, async () => {
      if (!visible(id, entry)) throw new ApplicationError('会话不可用');
      checkWrite();
      const before = entry.description;
      if (previous !== undefined && previous !== (before || '')) throw new ApplicationError('说明已更新，请重新打开');
      entry.description = description;
      try { await saveConversations(); }
      catch (error) { entry.description = before; throw error; }
    });
  }
  function rememberMetadata(turn, { worker }) {
    turn.metadata.set(worker, { title: worker.title, description: worker.description || '' });
  }
  async function editOne(item, { expertId, field, text }, turn, checkTurn) {
    const { profile, worker } = item;
    if (expertId !== expertIdOf(profile, worker) || !['title', 'description'].includes(field) || typeof text !== 'string') {
      throw new ApplicationError('请提供 expertId、title 或 description 字段和完整 text');
    }
    const previous = turn.metadata.get(worker);
    const title = previous?.title, description = previous?.description;
    const checkWrite = () => {
      checkTurn();
      check(turn.id, turn.entry, turn);
      if (!previous || !visible(profile.id, worker) || !sessionTrustAllTools(worker) ||
          worker.title !== title || (field === 'description' && (worker.description || '') !== description)) {
        throw new ApplicationError('会话或原值已变化，请用 describe 重新核对');
      }
    };
    if (field === 'title') {
      await lifecycle.writeSession(profile.id, worker.sessionId, async () => {
        checkWrite();
        await saveSessionTitle({ conversations, saveConversations, publishProfile, publishTitle }, profile.id, worker, text);
        previous.title = worker.title;
      });
    } else {
      await saveDescription(profile.id, worker, { description: text }, checkWrite);
      previous.description = text;
    }
    return { ...summary(item), updated: field };
  }
  async function edit(input, turn, checkTurn) {
    if (!turn) throw new ApplicationError('仅主 Bot 当前轮可修改会话资料');
    const targets = new Map();
    for (const item of directory()) targets.set(expertIdOf(item.profile, item.worker), item);
    const write = async change => {
      const item = targets.get(change?.expertId);
      if (!item || !sessionTrustAllTools(item.worker)) throw new ApplicationError('会话不可用，请通过 list 核对 expertId');
      return editOne(item, change, turn, checkTurn);
    };
    if (input.edits === undefined) return write(input);
    if (!Array.isArray(input.edits) || !input.edits.length) throw new ApplicationError('请提供非空 edits 数组');
    // Keep edits ordered so a rename and a description can share a stable id.
    const results = [];
    for (const change of input.edits) {
      checkTurn();
      check(turn.id, turn.entry, turn);
      const { expertId, field } = change || {};
      try {
        await write(change);
        results.push({ expertId, field, ok: true });
      } catch (error) {
        checkTurn();
        check(turn.id, turn.entry, turn);
        results.push({ expertId, field, ok: false, error: error instanceof ApplicationError ? error.message : '保存失败，请核对会话' });
      }
    }
    return { updated: results.filter(row => row.ok).length, results };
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
  return { visible, occupied, directory, self, capabilities, summary, mainBot, mainChanged, check, view, configure, rememberMetadata, edit, recover, generation: () => generation };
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
