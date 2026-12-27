import { tagActions } from '../../domain/session-tags.mjs';
import { expertHelp } from '../../domain/expert-guide.mjs';
import { createExpertQueue } from './expert-queue.mjs';
import { createIndependentStop } from './expert-stop.mjs';
import { expertHistory, expertTasks, promptProgress } from './expert-queries.mjs';
import { createExpertDispatch } from './expert-dispatch.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { expertLimits } from '../../../shared/contracts/expert.js';
import { expertKey, expertMessage, resolveExpert } from '../../domain/expert-directory.mjs';

// A timed-out wait must detach even if the expert keeps working for hours.
function waitForJob(job) {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      job.waiters.delete(finish);
      resolve();
    }
    const timer = setTimeout(finish, 8000).unref();
    job.waiters.add(finish);
  });
}

export function createExpertJobs(deps) {
  const { sessions, lifecycle, steer } = deps;
  const dispatch = createExpertDispatch(deps);
  const { active, handles, snapshot, current } = dispatch;
  const queue = createExpertQueue(deps, dispatch);
  const independent = createIndependentStop(deps, active);
  const { visible, directory } = sessions;
  function summary(item, { panel = false } = {}) {
    const role = sessions.summary(item);
    if (!panel) delete role.canHold;
    const { capabilities, available } = role;
    const { worker, profile } = item;
    let steerJobId;
    if (available && !worker.mainBot && capabilities.steer && !capabilities.queueOnly &&
        !lifecycle.isLocked(profile.id, worker.sessionId)) {
      const job = active.get(worker);
      if (!job) steerJobId = independent.running(item)?.jobId;
      else if (snapshot(worker, capabilities).canSteer) steerJobId = job.record.jobId;
    }
    if (steerJobId) {
      role.startBlocked = role.blocked;
      delete role.blocked;
    }
    return { ...role, canSteer: !!steerJobId, canDispatch: role.canStart || !!steerJobId,
      ...(steerJobId && { steerJobId }) };
  }
  async function insert(item, input, valid) {
    const state = summary(item);
    if (!state.canSteer || state.steerJobId !== input.jobId) {
      if (state.capabilities.queueOnly) throw new ApplicationError('当前模型忙时只接受主 Bot 排队');
      if (state.capabilities.steer === false) throw new ApplicationError('当前 CLI 不支持主 Bot 插话，请使用排队');
      throw new ApplicationError('当前回复已变化或尚未就绪，请通过 tasks 重新核对');
    }
    const result = await steer(item.profile, { sessionId: item.worker.sessionId, text: expertMessage(input.text, expertLimits.steer) },
      () => valid() && summary(item).steerJobId === input.jobId, true);
    if (result.status >= 400) throw new ApplicationError(result.value.error);
  }
  function observe(turn, item) {
    sessions.rememberMetadata(turn, item);
    queue.observe(turn, item);
    independent.observe(turn, item);
  }
  async function command(id, entry, input, turn, checkTurn) {
    if (dispatch.closing()) throw new ApplicationError('服务正在关闭');
    sessions.check(id, entry, turn);
    const { action, jobId } = input || {};
    if (['status', 'wait', 'cancel', 'steer'].includes(action) && (typeof jobId !== 'string' || !jobId)) {
      throw new ApplicationError('请提供 jobId，可用 tasks 查询当前任务编号');
    }
    if (action === 'help') return expertHelp(input.topic, deps.expertSettings?.fields(entry));
    const owner = expertKey(id, entry.sessionId);
    const describe = item => {
      const role = summary(item);
      if (turn && role.available) {
        queue.observe(turn, item);
        if (action === 'describe' || !turn.metadata.has(item.worker)) sessions.rememberMetadata(turn, item);
      }
      return role;
    };
    if (action === 'list') return Array.from(directory(entry), describe);
    if (tagActions.includes(action)) {
      if (!turn) throw new ApplicationError('仅主 Bot 当前轮可管理标签');
      const resolve = () => {
        const ids = input.expertIds ?? (input.expertId === undefined ? [] : [input.expertId]);
        if (!Array.isArray(ids) || (input.expertIds !== undefined && (!ids.length || input.expertId !== undefined)) ||
            ids.some(value => typeof value !== 'string' || !value)) throw new ApplicationError('请提供 expertId 或非空 expertIds');
        const rows = [...directory(entry)];
        return [...new Set(ids)].map(expertId => {
          const item = expertId === 'self' ? sessions.self(id, entry) : resolveExpert(rows, { expertId });
          return { profileId: item.profile.id, sessionId: item.worker.sessionId };
        });
      };
      const { tags, revision, tagId } = await deps.sessionTags.execute(input, resolve, () => {
        checkTurn();
        sessions.check(id, entry, turn);
      });
      return { tags, revision, tagId };
    }
    if (action === 'edit') return sessions.edit(input, turn, checkTurn);
    const rows = [...directory(entry)];
    if (['pauseQueue', 'resumeQueue', 'clearQueue'].includes(action)) {
      return queue.execute(turn, resolveExpert(rows, input), action, checkTurn);
    }
    if (action === 'settings' || action === 'set') {
      if (action === 'set' && !turn) throw new ApplicationError('仅主 Bot 当前轮可修改输入栏设置');
      const item = input.expertId === 'self' ? sessions.self(id, entry) : resolveExpert(rows, input);
      return deps.expertSettings.execute(item, input, () => {
        checkTurn?.();
        sessions.check(id, entry, turn);
      });
    }
    if (action === 'tasks') return expertTasks(deps, rows, input, active, {
      snapshot, summary: describe, stopControls: (item, task) => independent.controls(turn, item, task),
    });
    if (action === 'status' && turn) {
      const receipt = independent.lookup(turn, input);
      if (receipt) return receipt;
    }
    if (action === 'cancel' && turn && input.expertId && !input.queuedOnly) {
      const item = resolveExpert(rows, input);
      if (!dispatch.find(item.worker, jobId, owner)) return independent.request(turn, item, input, checkTurn);
    }
    if (['start', 'queue', 'describe', 'history'].includes(action)) {
      const self = input.expertId === 'self' && action === 'describe';
      const item = self ? sessions.self(id, entry) : resolveExpert(rows, input);
      const { worker, profile: target } = item;
      if (action === 'history') {
        const page = await expertHistory(deps.readTranscriptPage, item, input.cursor);
        checkTurn?.();
        sessions.check(id, entry, turn);
        if (!visible(target.id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('专家会话已变化');
        return page;
      }
      if (action === 'describe') return { ...describe(item), recentJobs: dispatch.receipts(worker, owner), description: worker.description || '', workspace: worker.cwd };
      return dispatch.submit(id, entry, item, input, turn, checkTurn);
    }
    // A steer cannot fall back to a new prompt or queue.
    if (action === 'steer' && input.expertId && handles.get(jobId)?.record.expertId !== input.expertId) {
      const item = resolveExpert(rows, input);
      const reply = independent.running(item);
      if (!reply || reply.jobId !== jobId) throw new ApplicationError('任务不属于该会话当前独立回复');
      await insert(item, input, () => independent.running(item)?.prompt === reply.prompt);
      checkTurn?.();
      sessions.check(id, entry, turn);
      const live = independent.observe(turn, item);
      return { expertId: input.expertId, jobId, source: 'independent', status: 'accepted', canCancel: live?.prompt === reply.prompt };
    }
    const match = typeof jobId === 'string' && jobId && rows.find(row => dispatch.find(row.worker, jobId, owner));
    if (!match || (input.expertId !== undefined && input.expertId !== expertKey(match.profile.id, match.worker.sessionId))) throw new ApplicationError('任务不属于当前主 Bot 或已过期');
    const { profile, worker } = match;
    if (!sessionTrustAllTools(worker)) throw new ApplicationError('专家会话未开启跳过审核');
    const job = handles.get(jobId), record = dispatch.find(worker, jobId, owner);
    if (action === 'cancel' && input.queuedOnly && record.status !== 'queued') throw new ApplicationError('任务已出队，请先核对进度');
    if (action === 'wait' && job) {
      if (record.status !== 'queued' || worker.workState?.queueEnabled !== false) await waitForJob(job);
    } else if (action === 'cancel' && job && snapshot(worker, sessions.capabilities(match), record).canCancel) await dispatch.stop(job);
    else if (action === 'steer') {
      if (job?.task?.status !== 'running' || job.stopped) throw new ApplicationError('专家当前未在回复');
      await insert(match, input, () => current(job) && !job.stopped);
    } else if (!['status', 'wait', 'cancel'].includes(action)) throw new ApplicationError('未知专家操作');
    checkTurn?.();
    sessions.check(id, entry, turn);
    if (!visible(profile.id, worker) || !sessionTrustAllTools(worker)) throw new ApplicationError('任务已变化');
    return snapshot(worker, sessions.capabilities(match), record);
  }
  const { start, endTurn, has, retire, shutdown, settle, dispatchQueued } = dispatch;
  return { observe, start, command, endTurn, snapshot, summary, has, retire, shutdown, settle, dispatchQueued };
}
