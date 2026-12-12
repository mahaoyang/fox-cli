import { restoreRunningTask } from '../../modules/session-activity.js';
import { $, esc, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { effortNames, effortChoices, effortOption } from '../../../shared/policies/reasoning.js';
import { ccrClientFamily } from '../../../shared/policies/providers.js';
import { bindModelKeyboard } from './keyboard.js';

export function createModelsController({ state, selected, conversationScope, resources, queueKey, activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, pricing, ensureSession, rememberDefaults }) {
  let modelDialogRevision = 0;
  bindModelKeyboard($('#model-modal'));
  const modelRate = model => pricing?.modelRate(selected(), model, modelChoices()) || '';

  function blocked(model) {
    const item = selected(), lock = state.modelLock;
    if (!lock || lock.profileId !== item?.id || lock.sessionId !== item.sessionId) return false;
    if (item.provider !== 'ccr') return true;
    const value = model || state.configOptions.find(option => option.id === 'model')?.currentValue;
    const client = modelChoices().find(choice => choice.value === value)?._meta?.fox?.executionClient;
    return (client || ccrClientFamily(value || '')) === 'claude';
  }
  function pendingModelOptions() {
    const key = queueKey();
    const pending = key && resources.get(key).pendingModelOptions;
    return pending && !blocked(pending.model) ? pending : null;
  }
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
        if (blocked(pending.model)) return true;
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
      if (blocked(pending.model)) return true;
      if (error.code === 'model_option_rejected' || error.code === 'invalid_input') {
        resources.set(key, { pendingModelOptions: null });
        await resources.flush();
      }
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
    if (blocked() && selected()?.provider !== 'ccr') return;
    if (state.busy && !state.replyPending && !state.compacting) return toast('请等待当前操作完成');
    const item = selected(), modal = $('#model-modal');
    const opening = modal.classList.contains('hidden');
    if (opening) modelDialogRevision++;
    const revision = modelDialogRevision, conversationCurrent = conversationScope.capture();
    const dialogCurrent = () => conversationCurrent() && modelDialogRevision === revision && !modal.classList.contains('hidden');
    if (opening && item) {
      void refreshProfileModels(item);
      if (pricing?.hasReferenceQuota(item) && refreshCredits) void refreshCredits(true, item, true).then(() => {
        if (dialogCurrent()) openModels();
      });
    }
    const option = state.configOptions.find(o => o.id === 'model');
    const pending = pendingModelOptions();
    const showPrices = !!pricing?.hasPrices(item);
    $('#model-options').classList.add('model-grid');
    $('#model-options').classList.toggle('model-price-grid', showPrices);
    const formatPrice = (value, model) => pricing.formatPrice(item, value, model);
    const showRate = !!pricing && pricing.hasRate?.(item) !== false;
    $('#model-price-note').classList.toggle('hidden', !showPrices || !showRate);
    $('#model-options').classList.toggle('model-price-without-rate', showPrices && !showRate);
    $('#model-options').classList.toggle('model-name-grid', !showRate);
    const rateHeading = showRate ? '<span>倍率</span>' : '';
    const priceHeadings = showPrices ? '<span>输入</span><span>输出</span><span>缓存输入</span>' : '';
    const header = showRate || showPrices ? `<div class="model-grid-row model-grid-head"><span></span>${rateHeading}${priceHeadings}</div>` : '';
    const rows = modelChoices().map(o => {
      const current = o.value === (pending?.model || (!selected()?.sessionId ? selected()?.settings?.model : '') || option?.currentValue);
      const name = `${current ? '<svg class="model-current-dot" viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="3"/></svg>' : ''}${esc(o.name || o.value)}${o.isDefault === true ? '<span class="model-default-badge" role="img" aria-label="CLI 默认" title="CLI 默认">◇</span>' : ''}`;
      const cells = showPrices ? `<span class="model-name">${name}</span>${showRate ? `<span>${esc(modelRate(o))}</span>` : ''}${[0, 1, 2].map(i => `<span>${formatPrice(pricing.modelPrice(item, o)?.[i], o)}</span>`).join('')}` : `<span class="model-name">${name}</span>${showRate ? `<span>${esc(modelRate(o))}</span>` : ''}`;
      return `<button class="command-option model-grid-row" data-model="${esc(o.value)}" ${blocked(o.value) ? 'disabled' : ''} aria-pressed="${current}">${cells}</button>`;
    }).join('');
    $('#model-options').innerHTML = rows ? `${showPrices ? '<div class="model-price-unit" title="标准 API 参考价。账户额度另计，长上下文和加速档价格以供应商为准。">官方参考价 · USD / 百万 token</div>' : ''}${header}${rows}` : '<p>当前 CLI 未提供模型列表</p>';
    const depthOptions = blocked() || (pending?.model && pending.model !== option?.currentValue) ? [] : state.configOptions.filter(o => o.id !== 'model' && o.type === 'select' && (o.category === 'thought_level' || /effort|thinking|reasoning|思考|深度/i.test(o.id + ' ' + o.name)));
    if (selected()?.provider === 'kiro' && (pending?.model || (!selected()?.sessionId ? selected()?.settings?.model : '') || option?.currentValue) === 'auto') $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">思考强度：自动。Kiro auto 不支持手动设置；请选择具体模型以查看其支持的档位。</p>');
    $('#model-options').insertAdjacentHTML('beforeend', depthOptions.map(o => `<div class="effort-options"><span>思考程度</span><div>${effortButtons(o, 'data-effort')}</div></div>`).join(''));
    if (selected()?.provider === 'ccr' && selected()?.sessionId) $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">Codex 和 Claude 各自保留对话上下文。</p>');
    $('#model-options').insertAdjacentHTML('beforeend', '<p class="settings-note">↑ ↓ 选择模型 · ← → 选择思考强度 · Enter 确认</p>');
    document.querySelectorAll('[data-effort]').forEach(b => b.onclick = () => changeModel(b.dataset.effort, b.dataset.effortConfig));
    $('#model-error').classList.add('hidden'); $('#model-modal').classList.remove('hidden');
    document.querySelectorAll('[data-model]').forEach(b => b.onclick = () => changeModel(b.dataset.model));
    if (showPrices) void pricing.refresh(item, modelChoices()).then(updated => {
      if (!updated || !dialogCurrent()) return;
      const models = new Map(modelChoices().map(model => [model.value, model]));
      for (const button of $('#model-options').querySelectorAll('[data-model]')) {
        const model = models.get(button.dataset.model);
        if (!model) continue;
        if (showRate) button.children[1].textContent = modelRate(model);
        const price = pricing.modelPrice(item, model);
        for (let i = 0; i < 3; i++) button.children[i + (showRate ? 2 : 1)].textContent = formatPrice(price?.[i], model);
      }
    });
  }
  async function changeModel(value, configId = 'model') {
    if (state.busy && !state.replyPending && !state.compacting) return;
    const locked = () => blocked(configId === 'model' ? value : undefined);
    if (locked()) return;
    const item = selected(), sessionId = item?.sessionId;
    const current = conversationScope.latest('model-choice');
    let effortId;
    const patch = configId === 'model' ? { model: value } : { reasoningEffort: value };
    try {
      if (configId === 'model' && item && !item.simulation && (['codex', 'claude'].includes(item.provider) || !sessionId)) {
        const preview = await api(`/api/instances/${item.id}/model-options?model=${encodeURIComponent(value)}&reasoningEffort=`);
        if (!current()) return;
        const depth = effortOption(preview.configOptions);
        patch.reasoningEffort = value ? depth?.currentValue || '' : '';
        effortId = depth?.id;
        if (!sessionId) setConfigOptions(preview.configOptions || []);
      }
      if (locked()) return;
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
    if (!current() || locked()) return;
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
    if (!await ensureSession(item) || !current() || locked() || (targetKey && queueKey() !== targetKey)) return;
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

  return { modelRate, blocked, pendingModelOptions, applyPendingModelOptions, openModels, changeModel };
}
