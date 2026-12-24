import { contextTooltip } from '../../../shared/policies/context-usage/index.js';
import { agentAccountCapabilities } from '../../../shared/policies/agent-features.js';
import { effortNames, effortChoices, effortOption } from '../../../shared/policies/reasoning.js';
import { STANDARD_SPEED, speedOption, speedShortName } from '../../../shared/policies/speed.js';

const CONTEXT_SNAPSHOT_LIMIT = 64;
// The bar drops provider and family prefixes that carry little; the menu and hover keep full names.
const barModelName = name => String(name)
  .replace(/^.*[\/,](?=.)/, '')
  .replace(/^(gpt|gemini|claude)[- ](?=.)/i, '')
  .replace(/^deepseek(?=$|[- ])/i, 'ds')
  .replace(/^Orchestrator \((.+)\)$/i, 'Orch $1')
  .replace(/\b(\d)-(\d)\b/g, '$1.$2') // a hyphenated version number, as in sonnet-4-6
  .replace(/-/g, ' ');

// Kiro bills by a credit multiplier; every other rate compares list prices with the dearest model.
const rateHint = (provider, rate) => !rate ? '' : !/\d/.test(rate) ? rate
  : provider === 'kiro' ? `积分倍率 ${rate}` : `相对价格 ${rate}，最贵的模型为 1×`;

export function createContextState({ state, selected }) {
  const contextSnapshots = new Map();
  function currentModel() {
    return state.configOptions.find(option => option.id === 'model')?.currentValue;
  }
  function contextKey(item, sessionId, model) { return `${item.id}:${sessionId}:${model || ''}`; }

  // Keep model changes, context invalidation and queued choices on the same state path.
  function setContextUsage(context, { invalidate = false } = {}) {
    state.contextDetails = context;
    state.contextUsage = context?.percentage ?? null;
    const item = selected(), sessionId = item?.sessionId;
    if (!item || !sessionId || (!context && !invalidate)) return;
    const key = contextKey(item, sessionId, currentModel());
    contextSnapshots.delete(key);
    if (!context) return;
    contextSnapshots.set(key, context);
    while (contextSnapshots.size > CONTEXT_SNAPSHOT_LIMIT) contextSnapshots.delete(contextSnapshots.keys().next().value);
  }
  function restoreContextUsage() {
    const item = selected();
    if (!item?.sessionId) return false;
    const key = contextKey(item, item.sessionId, currentModel());
    const cached = contextSnapshots.get(key);
    if (!cached) return false;
    setContextUsage(cached);
    return true;
  }
  function setConfigOptions(options) {
    const model = currentModel();
    state.configOptions = options || [];
    if (model !== currentModel()) setContextUsage(null);
  }
  return { currentModel, setContextUsage, restoreContextUsage, setConfigOptions };
}

export function createModelUsage({ modelBlocked = () => false, $, state, selected, modelChoices, supports, pendingModelOptions, modelRate, renderChatTarget, renderCreditPlaceholder }) {
  function composerModel() {
    const option = state.configOptions.find(o => o.id === 'model');
    const value = pendingModelOptions()?.model || (!selected()?.sessionId && selected()?.settings?.model) || option?.currentValue;
    return modelChoices().find(o => o.value === value) || { value };
  }
  function renderUsage() {
    renderChatTarget();
    $('#composer-defaults').disabled = !selected();
    const hasSession = !!selected()?.sessionId;
    const option = state.configOptions.find(o => o.id === 'model');
    const pending = pendingModelOptions();
    const model = composerModel();
    const { value } = model;
    if (selected()?.provider === 'antigravity') renderCreditPlaceholder();
    const modelName = model?.name || value || '模型待确认';
    const modelLabel = barModelName(modelName);
    const rate = value ? modelRate(model) : '';
    $('#model-label').textContent = modelLabel;
    // An unknown price is worth a hover, not room in the bar.
    $('#model-rate').textContent = /\d/.test(rate) ? rate : '';
    $('#current-model').title = value ? [value, rateHint(selected()?.provider, rate), pending?.model ? '当前任务结束后生效' : ''].filter(Boolean).join('\n') : '切换模型';
    const depth = effortOption(state.configOptions);
    $('#current-effort').classList.toggle('hidden', !effortChoices(depth).length || !!(pending?.model && pending.model !== option?.currentValue));
    $('#current-model').classList.toggle('setting-pending', !!pending?.model && pending.model !== option?.currentValue);
    $('#current-effort').classList.toggle('setting-pending', !!pending?.effort && pending.effort !== depth?.currentValue);
    const depthValue = pending?.effort || (hasSession ? depth?.currentValue : selected()?.settings?.reasoningEffort || depth?.currentValue);
    const effortLabel = effortNames[depthValue] || (depthValue && depthValue !== 'default' ? depthValue : '深度待确认');
    $('#effort-label').textContent = effortLabel;
    $('#current-effort').title = `思考深度：${effortLabel}\n${pending?.effort ? '当前任务结束后生效' : '点击调整'}`;
    const speed = speedOption(state.configOptions), speedValue = pending?.speed || speed?.currentValue;
    const speedLabel = speed?.options.find(choice => choice.value === speedValue)?.name || '正常';
    const speedButton = $('#current-speed');
    speedButton.classList.toggle('is-standard', speedValue === STANDARD_SPEED);
    speedButton.classList.toggle('hidden', !hasSession || !speed || !!(pending?.model && pending.model !== option?.currentValue));
    speedButton.classList.toggle('setting-pending', !!pending?.speed && pending.speed !== speed?.currentValue);
    $('#speed-label').textContent = speedShortName(speedLabel);
    speedButton.ariaLabel = `速度：${speedLabel}`;
    speedButton.title = `速度：${speedLabel}（仅当前会话）\n${pending?.speed ? '当前任务结束后生效' : '点击调整'}`;
    const locked = modelBlocked();
    const modelLocked = locked && selected()?.provider !== 'ccr';
    const hint = '后台任务运行中\n结束后可切换';
    if (locked) {
      $('#current-effort').title = hint;
      $('#effort-menu').classList.add('hidden');
      speedButton.title = hint;
      $('#speed-menu').classList.add('hidden');
    }
    if (modelLocked) {
      $('#current-model').title = hint;
      document.querySelectorAll('.model-surface').forEach(el => el.classList.add('hidden'));
    }
    speedButton.disabled = $('#current-effort').disabled = locked || (state.busy && !state.replyPending && !state.compacting) || (!hasSession && selected()?.status !== 'running');
    // Without a session the list comes from the profile catalog. A running profile can open the picker, which re-requests the catalog when the list is still empty.
    $('#current-model').disabled = modelLocked || (!hasSession && selected()?.status !== 'running');
    const percentage = hasSession ? state.contextUsage : null;
    const showEstimatedPercentage = state.contextDetails?.percentageEstimated && !state.contextDetails.hideEstimateMark;
    const shown = percentage == null ? '' : `${showEstimatedPercentage ? '≈' : ''}${percentage.toFixed(1)}`;
    const button = $('#context-usage'), canCompact = hasSession && selected()?.status === 'running' && supports('compact');
    button.disabled = !canCompact;
    button.style.setProperty('--used', `${Math.min(100, percentage || 0)}%`);
    const [whole, fraction = ''] = shown.split('.');
    const share = button.querySelector('.context-percentage');
    share.firstElementChild.textContent = whole;
    share.lastElementChild.textContent = fraction;
    button.ariaLabel = `压缩上下文，已用${percentage == null ? '未知' : ` ${shown}%`}`;
    const context = hasSession ? state.contextDetails : null;
    button.title = contextTooltip(context, { brief: agentAccountCapabilities(selected()?.provider).briefContext }) + (canCompact && context ? '\n点击压缩' : '');
    button.classList.toggle('is-unknown', percentage == null);
    button.classList.toggle('usage-high', percentage >= 80);
  }
  return { composerModel, render: renderUsage };
}
