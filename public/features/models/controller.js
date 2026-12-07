import { usageFor } from '../../modules/profile-quota.js';
import { restoreRunningTask } from '../../modules/session-activity.js';
import { $, esc, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { effortNames, effortChoices, effortOption } from '../../../shared/policies/reasoning.js';
import { codexModelRate, codexModelPrice, antigravityModelRate, antigravityModelPrice, formatDollarPrice, refreshMissingCodexPrices } from '../../modules/model-pricing.js';
import { bindModelKeyboard } from './keyboard.js';

export function createModelsController({ state, selected, conversationScope, resources, queueKey, activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, ensureSession, rememberDefaults }) {
  let modelDialogRevision = 0;
  bindModelKeyboard($('#model-modal'));
  function modelPrice(model) {
    if (!model?.value) return null;
    const item = selected();
    if (item?.provider === 'antigravity') return antigravityModelPrice(model);
    return item?.provider === 'ccr'
      ? usageFor(item.id)?.model_reference_prices?.[model.value] || codexModelPrice(model)
      : codexModelPrice(model);
  }
  function modelRate(model) {
    if (selected()?.provider === 'antigravity') return antigravityModelRate(model, modelChoices());
    if (selected()?.provider === 'codex') return codexModelRate(model, modelChoices());
    if (selected()?.provider === 'ccr') return codexModelRate(model, modelChoices(), modelPrice);
    if (selected()?.provider === 'deepseek') return '按 token 计费';
    const rate = model?._meta?.kiro?.rateMultiplier;
    return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? `${rate}×` : '倍率未知';
  }

  function pendingModelOptions() { const key = queueKey(); return key ? resources.get(key).pendingModelOptions || null : null; }
  async function applyPendingModelOptions() {
    const item = selected(), key = queueKey(), pending = pendingModelOptions();
    if (!pending || !item || item.status !== 'running') return !pending;
    if (state.queueDraining) return true;
    if (state.busy || state.applyingModelOptions) return false;
    const sessionId = item.sessionId ?? null, activity = activityFor(key);
    const current = conversationScope.capture();
    let options = state.configOptions;
    activity.applyingModelOptions = true; activity.busy = true; renderUsage();
    try {
      // Save the requested choice before attempting it, so refresh or disconnect can retry.
      if (!await resources.flush()) throw new Error('无法保存待切换的设置');
      for (const [requestedId, value] of [['model', pending.model], [pending.effortId, pending.effort]]) {
        const configId = requestedId === 'model' ? 'model' : effortOption(options)?.id || requestedId;
        if (!configId || !value) continue;
        const option = options.find(o => o.id === configId);
        if (option?.currentValue === value) continue;
        const data = await api(`/api/instances/${item.id}/model`, 'POST', { value, configId, sessionId });
        options = data.session.configOptions || [];
        if (current()) setConfigOptions(options);
        const entry = item.conversations?.find(c => c.sessionId === sessionId);
        if (entry) entry.session = data.session;
      }
      resources.set(key, { pendingModelOptions: null });
      if (!await resources.flush()) { resources.set(key, { pendingModelOptions: pending }); throw new Error('无法保存切换结果'); }
      if (current()) rebuildCommands();
      // Missing context after a model change is filled by future CLI updates. Limit display work to cached state.
      return true;
    } catch (error) {
      activity.queueMayContinue = false;
      if (current()) state.queueMayContinue = false;
      if (current()) toast(error, { prefix: '切换失败：', suffix: '，请重新选择' });
      return false;
    } finally { activity.applyingModelOptions = false; activity.busy = false; restoreRunningTask(activity); if (current()) renderUsage(); }
  }
  function effortButtons(option, attribute) {
    const pending = pendingModelOptions();
    const current = pending?.effort || (!selected()?.sessionId ? selected()?.settings?.reasoningEffort : '') || option?.currentValue;
    const choices = effortChoices(option);
    const modelValue = state.configOptions.find(o => o.id === 'model')?.currentValue;
    const defaultEffort = modelChoices().find(m => m.value === modelValue)?._meta?.kiro?.defaultEffortLevel;
    return choices.map(choice => {
      const active = choice.value === current;
      const marks = `${choice.isDefault === true || (defaultEffort && choice.value === defaultEffort) ? '<span class="model-default-badge" role="img" aria-label="CLI 默认" title="CLI 默认">◇</span>' : ''}${active ? '<span class="effort-selected-badge" role="img" aria-label="已选中" title="已选中">✓</span>' : ''}`;
      return `<button type="button" class="command-option effort-option" ${attribute}="${esc(choice.value)}" data-effort-config="${esc(option?.id || '')}" aria-pressed="${active}" title="${esc(choice.description || '')}"><span>${esc(effortNames[choice.value] || choice.name || choice.value)}</span>${marks}</button>`;
    }).join('');
  }
  function openModels() {
    if (state.busy && !state.replyPending && !state.compacting) return toast('请等待当前操作完成');
    const item = selected(), modal = $('#model-modal');
    const opening = modal.classList.contains('hidden');
    if (opening) modelDialogRevision++;
    const revision = modelDialogRevision, conversationCurrent = conversationScope.capture();
    const dialogCurrent = () => conversationCurrent() && modelDialogRevision === revision && !modal.classList.contains('hidden');
    if (opening && item) {
      void refreshProfileModels(item);
      if (item.provider === 'ccr') void refreshCredits(true, item, true).then(() => {
        if (dialogCurrent()) openModels();
      });
    }
    const option = state.configOptions.find(o => o.id === 'model');
    const pending = pendingModelOptions();
    const codex = selected()?.provider === 'codex';
    const antigravity = selected()?.provider === 'antigravity';
    const showPrices = codex || antigravity || selected()?.provider === 'ccr';
    $('#model-price-note').classList.toggle('hidden', !showPrices);
    $('#model-options').classList.add('model-grid');
    $('#model-options').classList.toggle('model-price-grid', showPrices);
    const formatPrice = (codex || antigravity) ? formatDollarPrice : value => Number.isFinite(value) ? String(value) : '—';
    const showRate = true;
    $('#model-options').classList.toggle('model-name-grid', !showRate);
    const header = !showRate ? '' : showPrices ? '<div class="model-grid-row model-grid-head"><span></span><span>倍率</span><span>输入</span><span>输出</span><span>缓存输入</span></div>' : '<div class="model-grid-row model-grid-head"><span></span><span>倍率</span></div>';
    const rows = modelChoices().map(o => {
      const current = o.value === (pending?.model || (!selected()?.sessionId ? selected()?.settings?.model : '') || option?.currentValue);
      const name = `${current ? '<svg class="model-current-dot" viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="3"/></svg>' : ''}${esc(o.name || o.value)}${o.isDefault === true ? '<span class="model-default-badge" role="img" aria-label="CLI 默认" title="CLI 默认">◇</span>' : ''}`;
      const cells = showPrices ? `<span class="model-name">${name}</span><span>${esc(modelRate(o))}</span>${[0, 1, 2].map(i => `<span>${formatPrice(modelPrice(o)?.[i])}</span>`).join('')}` : `<span class="model-name">${name}</span>${showRate ? `<span>${esc(modelRate(o))}</span>` : ''}`;
      return `<button class="command-option model-grid-row" data-model="${esc(o.value)}" aria-pressed="${current}">${cells}</button>`;
    }).join('');
    $('#model-options').innerHTML = rows ? `${showPrices ? '<div class="model-price-unit" title="标准速度、短上下文 API 单价；不代表套餐额度消耗，不含长上下文及加速加价。">官方参考价 · USD / 百万 token</div>' : ''}${header}${rows}` : '<p>当前 CLI 未提供模型列表</p>';
    const depthOptions = pending?.model && pending.model !== option?.currentValue ? [] : state.configOptions.filter(o => o.id !== 'model' && o.type === 'select' && (o.category === 'thought_level' || /effort|thinking|reasoning|思考|深度/i.test(o.id + ' ' + o.name)));
    if (selected()?.provider === 'kiro' && (pending?.model || (!selected()?.sessionId ? selected()?.settings?.model : '') || option?.currentValue) === 'auto') $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">思考强度：自动。Kiro auto 不支持手动设置；请选择具体模型以查看其支持的档位。</p>');
    $('#model-options').insertAdjacentHTML('beforeend', depthOptions.map(o => `<div class="effort-options"><span>思考程度</span><div>${effortButtons(o, 'data-effort')}</div></div>`).join(''));
    if (selected()?.provider === 'ccr' && selected()?.sessionId) $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">Codex 和 Claude 各自保留对话上下文。</p>');
    $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">↑ ↓ 选择模型 · ← → 选择思考强度 · Enter 确认</p>');
    document.querySelectorAll('[data-effort]').forEach(b => b.onclick = () => changeModel(b.dataset.effort, b.dataset.effortConfig));
    $('#model-error').classList.add('hidden'); $('#model-modal').classList.remove('hidden');
    document.querySelectorAll('[data-model]').forEach(b => b.onclick = () => changeModel(b.dataset.model));
    if (codex) void refreshMissingCodexPrices(modelChoices(), missing => {
      const query = new URLSearchParams(missing.map(model => ['model', model.value.toLowerCase()]));
      return api(`/api/codex-prices?${query}`, 'GET', undefined, { retry: false });
    }).then(updated => {
      if (!updated || !dialogCurrent()) return;
      const choices = modelChoices();
      const models = new Map(choices.map(model => [model.value, model]));
      for (const button of $('#model-options').querySelectorAll('[data-model]')) {
        const model = models.get(button.dataset.model);
        if (!model) continue;
        button.children[1].textContent = codexModelRate(model, choices);
        const price = codexModelPrice(model);
        for (let i = 0; i < 3; i++) button.children[i + 2].textContent = formatDollarPrice(price?.[i]);
      }
    });
  }
  async function changeModel(value, configId = 'model') {
    if (state.busy && !state.replyPending && !state.compacting) return;
    const item = selected(), sessionId = item?.sessionId;
    const current = conversationScope.latest('model-choice');
    let effortId;
    const patch = configId === 'model' ? { model: value } : { reasoningEffort: value };
    try {
      if (configId === 'model' && item && !item.simulation && (item.provider === 'codex' || !sessionId)) {
        const preview = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(value)}&reasoningEffort=`);
        if (!current()) return;
        const depth = effortOption(preview.configOptions);
        patch.reasoningEffort = value ? depth?.currentValue || '' : '';
        effortId = depth?.id;
        if (!sessionId) setConfigOptions(preview.configOptions || []);
      }
      await rememberDefaults(patch);
    } catch (error) { if (current()) toast(error, { prefix: '默认值保存失败：', suffix: '' }); return; }
    function pendingSelection(previous = {}) {
      const pending = { ...previous };
      if (configId === 'model') {
        pending.model = value; delete pending.effort; delete pending.effortId;
        if (patch.reasoningEffort) { pending.effort = patch.reasoningEffort; pending.effortId = effortId; }
      } else { pending.effortId = configId; pending.effort = value; }
      return pending;
    }
    if (!current()) return;
    if (!sessionId) { $('#model-modal').classList.add('hidden'); await refreshProfileModels(item); if (current()) renderUsage(); return; }
    if (state.busy && (state.replyPending || state.compacting) && !state.applyingModelOptions) {
      const key = queueKey(); if (!key) return;
      const pending = pendingSelection(pendingModelOptions());
      resources.set(key, { pendingModelOptions: pending });
      $('#model-modal').classList.add('hidden'); renderUsage();
      return;
    }
    if (state.busy) return;
    if (pendingModelOptions()) {
      const pending = pendingSelection(pendingModelOptions());
      resources.set(queueKey(), { pendingModelOptions: pending });
      $('#model-modal').classList.add('hidden');
      await applyPendingModelOptions();
      return;
    }
    const targetKey = queueKey();
    if (!await ensureSession(item) || !current() || (targetKey && queueKey() !== targetKey)) return;
    const pending = pendingSelection();
    resources.set(queueKey(), { pendingModelOptions: pending });
    $('#model-modal').classList.add('hidden');
    await applyPendingModelOptions();
  }
  $('#current-model').onclick = openModels;
  $('#current-effort').onclick = () => {
    if (state.busy && !state.replyPending && !state.compacting) return;
    const option = effortOption(state.configOptions);
    if (!effortChoices(option).length) return;
    $('#effort-menu').innerHTML = effortButtons(option, 'data-depth');
    $('#effort-menu').classList.toggle('hidden');
    $('#effort-menu').querySelectorAll('[data-depth]').forEach(b => b.onclick = () => { $('#effort-menu').classList.add('hidden'); void changeModel(b.dataset.depth, option.id); });
  };
  document.addEventListener('click', event => { if (!event.target.closest('.model-controls')) $('#effort-menu').classList.add('hidden'); });
  $('#model-close').onclick = () => $('#model-modal').classList.add('hidden');

  return { modelRate, pendingModelOptions, applyPendingModelOptions, openModels, changeModel };
}
