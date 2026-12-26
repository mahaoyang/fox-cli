import { ccrClientFamily } from '../../../shared/policies/providers.js';
import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { speedOption } from '../../../shared/policies/speed.js';
import { optionChoices } from '../../../shared/policies/config-options.js';
import { latestContext } from '../../../shared/policies/context-usage/index.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { accountRateLimits, creditAllowance, creditRemaining } from '../../../shared/policies/account-quota.js';
import { readMounts } from '../../domain/session-mounts.mjs';
import { backgroundStopTarget, uniqueEditTarget } from '../../domain/expert-edit.mjs';
import { expertKey } from '../../domain/expert-directory.mjs';
import { listBackgroundTasks } from '../tasks/background-activity.mjs';

const fail = message => { throw new ApplicationError(message); };
function optionsFor(worker) {
  const options = worker.session?.configOptions || [];
  return { model: options.find(o => o.id === 'model'), effort: effortOption(options), speed: speedOption(options) };
}
function quota(provider, usage) {
  if (provider === 'antigravity') return { groups: (usage.groups || []).map(({ name, buckets }) =>
    ({ name, buckets: buckets.map(({ window, remainingFraction, resetsAt }) => ({ window, remainingFraction, resetsAt })) })) };
  if (provider === 'ccr') return { remainingMicros: usage.remaining_micros, usedMicros: usage.used_micros };
  if (provider === 'deepseek') return { available: usage.is_available, balances: (usage.balance_infos || [])
    .map(row => ({ currency: row.currency, total: row.total_balance })) };
  const limits = accountRateLimits(provider, usage);
  const bucket = row => row && ({ usedPercent: row.usedPercent, resetsAt: row.resetsAt, windowMinutes: row.windowDurationMins });
  const remaining = creditRemaining(creditAllowance(usage));
  return { primary: bucket(limits?.primary), secondary: bucket(limits?.secondary),
    remaining: remaining === Infinity ? 'unlimited' : remaining, available: usage.is_available };
}

// Only the current manager tool can write. This is an allow-list of composer
// operations, not a generic path into application settings or profile actions.
export function createExpertSettings(deps) {
  const { sessions, instances, mountContexts, listTools, videoEnabled, cliThreshold, actions, readUsage, notifyWork } = deps;
  const adapters = () => [...mountContexts].filter(([, adapter]) => adapter.composer);
  function fields(worker) {
    const model = Object.entries(optionsFor(worker)).filter(([, o]) => optionChoices(o).length).map(([key]) => key);
    return [...model, 'autoCompact', 'threshold', 'compact', ...(!worker.mainBot ? ['account'] : []),
      ...(videoEnabled() ? ['toolOn', 'toolOff', ...adapters().flatMap(([, a]) => a.composer.fields)] : [])];
  }
  function accounts(item) {
    return [...instances.values()].filter(p => !p.archived && p.id !== item.profile.id && !(p.proxyUri && p.proxyEnabled === false))
      .map(p => ({ id: p.id, name: p.name, provider: p.provider || 'kiro' }));
  }
  const tasks = item => listBackgroundTasks(deps, item.profile.id, item.worker.sessionId, { activeOnly: true });
  function background(item) {
    return tasks(item).map(({ toolCallId, status, kind }) => ({ taskId: toolCallId, status, kind }));
  }
  function namedTask(grant) {
    const matches = tasks(grant).filter(t => t.toolCallId === grant.taskId && t.status !== 'stopping');
    return matches.length === 1 && matches[0];
  }
  function captureBackground(message) {
    const grant = backgroundStopTarget(message, sessions.directory());
    if (grant && sessionTrustAllTools(grant.worker) && namedTask(grant)) return grant;
  }
  function current(item) {
    const { worker, profile } = item, { workState: work } = worker;
    const capabilities = sessions.capabilities(item);
    const context = latestContext(worker.events, { provider: profile.provider, model: capabilities.model });
    const mounts = videoEnabled() && readMounts(work?.mounts);
    const pending = work?.pendingModelOptions;
    return {
      account: { id: profile.id, name: profile.name }, capabilities, fields: fields(worker), queuePaused: work?.queueEnabled === false,
      options: Object.fromEntries(Object.entries(optionsFor(worker)).filter(([, opt]) => opt).map(([key, opt]) =>
        [key, { value: opt.currentValue, choices: optionChoices(opt).map(({ value, name }) => ({ value, name })) }])),
      ...(pending && { pending: { model: pending.model, effort: pending.effort, speed: pending.speed } }),
      contextPercent: context?.percentage ?? null, autoCompact: work?.autoCompact ?? worker.settings?.autoCompact ?? false,
      threshold: cliThreshold(profile.provider), thresholdScope: 'cli', background: background(item),
      ...(mounts && { selectedTools: mounts.selectedTools, contexts: Object.fromEntries(adapters().map(([id, a]) =>
        [id, a.normalize(mounts.contexts[id])])) }),
    };
  }
  async function execute(item, input, check, turn) {
    const { worker, profile } = item, id = profile.id, sessionId = worker.sessionId;
    const { field, action, text } = input;
    const video = videoEnabled();
    const adapter = video && adapters().find(([, a]) => a.composer.fields.includes(field));
    const validate = () => {
      check();
      if (!sessions.visible(id, worker) || !sessionTrustAllTools(worker) || video !== videoEnabled()) fail('会话或可用设置已变化，请重新查询');
    };
    validate();
    if (action === 'settings') {
      if (!field) {
        const state = current(item);
        if (turn?.backgroundStop?.worker === worker) {
          state.fields.push('stopBackground');
          state.authorizedTaskId = turn.backgroundStop.taskId;
        }
        return state;
      }
      if (field === 'account') return accounts(item);
      if (field === 'usage') {
        const response = await readUsage?.(id, profile);
        validate();
        if (!response?.value?.usage) fail('当前账号没有可用额度数据');
        return quota(profile.provider, response.value.usage);
      }
      if (video && field === 'tools') return listTools().map(({ id, displayName, name, exists }) =>
        ({ id, name: displayName || name, available: exists !== false }));
      if (adapter) {
        const [key, a] = adapter;
        const result = await a.composer.choices(field, readMounts(worker.workState?.mounts).contexts[key]);
        validate();
        return result;
      }
      fail('当前设置无此查询项');
    }
    const invoke = async (group, operation, values) => {
      validate();
      const result = await actions()[group]({ id, operation, input: { sessionId, ...values } });
      if (result.status >= 400) fail(result.value.error);
      return result.value;
    };
    if (field === 'stopBackground') {
      const grant = turn?.backgroundStop;
      if (!grant || grant.worker !== worker || grant.taskId !== text || grant.title !== worker.title ||
          uniqueEditTarget(sessions.directory(), grant.target)?.worker !== worker) fail('需要用户本轮明确点名会话和后台任务编号');
      const task = namedTask(grant);
      if (!task) fail('后台任务已变化');
      delete turn.backgroundStop;
      const result = await invoke('tasks', 'background-task', { action: 'stop', toolCallId: text, taskOwner: task.owner });
      return { field, taskId: text, requested: result?.requested !== false };
    }
    if (!fields(worker).includes(field) || typeof text !== 'string' || text.length > 8192) fail('该设置当前不可修改或参数无效');
    const work = async value => {
      await invoke('sessions', 'work-state', { value });
      notifyWork(id, sessionId, !!value.pendingModelOptions);
    };
    const busy = () => sessions.occupied(id, worker) || worker.expertQueue?.length || ['starting', 'stopping'].includes(worker.expertTask?.status);
    const requireIdle = () => { if (busy()) fail('请等当前任务和队列结束后再修改'); };
    let status = 'applied';
    const option = optionsFor(worker)[field];
    if (option) {
      const selected = optionChoices(option).find(choice => choice.value === text);
      if (!selected) fail('请选择 settings 返回的可用选项');
      const client = field === 'model' && profile.provider === 'ccr'
        ? selected._meta?.fox?.executionClient || ccrClientFamily(text) : sessions.capabilities(item).client;
      if (client === 'claude' && background(item).some(task => task.taskId?.startsWith('claude-background:'))) {
        fail('请等 Claude 后台任务结束再切换');
      }
      const pending = worker.workState?.pendingModelOptions;
      if (pending?.model && field !== 'model') fail('请等模型切换后重新查询选项');
      if (busy() || pending) {
        if (worker.workState?.queueEnabled === false) fail('队列已暂停，未添加待生效模型设置');
        const patch = field === 'model' ? { model: text } : { ...pending, [field]: text, ...(field === 'effort' && { effortId: option.id }) };
        await work({ pendingModelOptions: patch });
        status = 'pending';
      } else {
        if (worker.disconnected) await deps.startAcp(profile);
        await invoke('tasks', 'model', { configId: option.id, value: text });
      }
    } else if (field === 'account') {
      requireIdle();
      if (!accounts(item).some(p => p.id === text)) fail('请选择可用的目标账号');
      const result = await invoke('sessions', 'transfer', { mode: 'handoff', targetId: text });
      return { status, field, expertId: expertKey(result.targetId, result.sessionId) };
    } else if (field === 'threshold') {
      if (!/^(?:[1-9]\d?|100)$/.test(text)) fail('压缩阈值须为 1–100 的整数');
      await invoke('application', 'update-settings', { tools: { [profile.provider || 'kiro']: { threshold: Number(text) } } });
    } else if (field === 'autoCompact') {
      if (!['true', 'false'].includes(text)) fail('自动压缩请指定 true 或 false');
      await work({ autoCompact: text === 'true' });
    } else if (field === 'compact') {
      if (text !== 'now') fail('手动压缩请传 now');
      if (sessions.capabilities(item).compact === false) fail('当前 CLI 不支持压缩');
      if (busy()) {
        const command = { id: randomUUID(), kind: 'compact', text: '压缩' };
        const state = worker.workState;
        if (state?.queueEnabled === false) fail('队列已暂停，压缩未入队');
        if ([state?.queueRunning, ...state?.queue || []].some(row => row?.kind === 'compact' || row?.text === '/compact')) fail('已有压缩任务');
        await work({ queueDelta: { base: [], order: [command.id], changes: [command] } });
        return { field, status: 'queued', taskId: command.id };
      }
      if (worker.disconnected) await deps.startAcp(profile);
      const task = await invoke('tasks', 'compact', { async: true, jobId: randomUUID() });
      return { field, status: task.status, taskId: task.jobId };
    } else {
      const before = worker.workState?.mounts;
      const { contexts, selectedTools } = readMounts(before);
      const selected = new Set(selectedTools), tools = listTools();
      const mounts = {};
      if (adapter) {
        if (!worker.mainBot) requireIdle();
        const [key, a] = adapter;
        const value = await a.composer.select(field, text, contexts[key], tools, selected);
        validate();
        if (worker.workState?.mounts !== before) fail('会话挂载已变化，请重新查询');
        if (!worker.mainBot) requireIdle();
        mounts.contexts = { [key]: value };
      } else if (field === 'toolOn') {
        if (!tools.some(t => t.id === text && t.exists !== false)) fail('工具不可用');
        selected.add(text);
      } else if (field === 'toolOff') {
        if (!selected.delete(text)) fail('工具未挂载');
      } else fail('未知设置');
      if (selected.size > 100) fail('会话工具过多');
      mounts.selectedTools = [...selected];
      await work({ mounts });
    }
    validate();
    return { status, field, ...current(item) };
  }
  return { execute, fields, captureBackground };
}
