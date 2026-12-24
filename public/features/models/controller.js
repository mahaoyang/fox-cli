import { restoreRunningTask } from '../../core/session-activity.js';
import { $, esc, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { effortNames, effortChoices, effortOption } from '../../../shared/policies/reasoning.js';
import { speedOption } from '../../../shared/policies/speed.js';
import { ccrClientFamily } from '../../../shared/policies/providers.js';
import { bindModelKeyboard } from './keyboard.js';
import { featuredModels, sortByRelease, recentModels, rememberRecentModel } from './featured.js';

export function createModelsController({ state, selected, conversationScope, resources, queueKey, activityFor, renderUsage, setConfigOptions, rebuildCommands, modelChoices, refreshProfileModels, refreshCredits, pricing, ensureSession, rememberDefaults }) {
  bindModelKeyboard($('#model-menu'));
  const closePickers = () => $('#model-menu').classList.add('hidden');
  const modelRate = model => pricing?.modelRate(selected(), model, modelChoices()) || '';

  function hideModelSurfaces() {
    document.querySelectorAll('.model-surface').forEach(el => el.classList.add('hidden'));
  }
  function onModelLock(scope) {
    if ((state.modelLock ?? null) === scope) return;
    state.modelLock = scope;
    if (selected()?.provider === 'ccr') hideModelSurfaces();
    renderUsage();
  }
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
      if (!await resources.flush(key)) throw new Error('无法保存待切换的设置');
      for (const [requestedId, value] of [['model', pending.model], [pending.effortId, pending.effort], ['speed', pending.speed]]) {
        const configId = ['model', 'speed'].includes(requestedId) ? requestedId : effortOption(options)?.id || requestedId;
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
      if (!await resources.flush(key)) { resources.set(key, { pendingModelOptions: pending }); throw new Error('无法保存切换结果'); }
      if (current()) rebuildCommands();
      // Missing context after a model change is filled by future CLI updates. Limit display work to cached state.
      return true;
    } catch (error) {
      if (blocked(pending.model)) return true;
      if (error.code === 'model_option_rejected' || error.code === 'invalid_input') {
        resources.set(key, { pendingModelOptions: null });
        await resources.flush(key);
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
  function speedButtons(option) {
    const current = pendingModelOptions()?.speed || option.currentValue;
    return option.options.map(choice => {
      const active = choice.value === current;
      return `<button type="button" class="command-option effort-option" data-speed="${esc(choice.value)}" aria-pressed="${active}" title="${esc(choice.description || '')}"><span>${esc(choice.name || choice.value)}</span>${active ? '<span class="effort-selected-badge" role="img" aria-label="已选中" title="已选中">✓</span>' : ''}</button>`;
    }).join('');
  }
  // One light popover above the button: featured models first, the rest expand in place. No modal.
  let menuRevision = 0, expanded = false;
  const showRateOf = item => !!pricing && pricing.hasRate?.(item) !== false;
  function renderModelMenu() {
    const item = selected(), option = state.configOptions.find(o => o.id === 'model'), pending = pendingModelOptions();
    const currentValue = pending?.model || (!item?.sessionId ? item?.settings?.model : '') || option?.currentValue;
    const models = modelChoices();
    const featured = item?.provider === 'claude' && models.some(model => model.overflow)
      ? models.filter(model => !model.overflow)
      : featuredModels(models, currentValue, { recent: recentModels(item?.provider), provider: item?.provider });
    const shown = expanded ? sortByRelease(models, item?.provider) : featured, hidden = models.length - shown.length;
    const showPrices = !!pricing?.hasPrices(item), showRate = showRateOf(item);
    const rows = shown.map(o => {
      const active = o.value === currentValue;
      const price = showPrices ? pricing.modelPrice(item, o) : null, rate = showRate ? modelRate(o) : '';
      const costs = showPrices ? [price?.[0], price?.[1]].map(value => pricing.formatPrice(item, value, o)) : [];
      // "价格未知" already says it; do not follow it with two dashes.
      const cost = rate && costs.every(value => value === '—') ? '' : costs.join(' / ');
      const meta = [rate, cost].filter(Boolean).join(' · ');
      const detail = showPrices ? `输入 ${pricing.formatPrice(item, price?.[0], o)} · 输出 ${pricing.formatPrice(item, price?.[1], o)} · 缓存输入 ${pricing.formatPrice(item, price?.[2], o)}（美元/百万 token，参考价）${rate ? `\n估算倍率 ${rate}` : ''}` : rate && `估算倍率 ${rate}`;
      const mark = o.isDefault === true ? '<span class="model-default-badge" role="img" aria-label="CLI 默认" title="CLI 默认">◇</span>' : '';
      return `<button type="button" role="menuitemradio" aria-checked="${active}" class="command-option model-menu-item" data-model-pick="${esc(o.value)}" ${blocked(o.value) ? 'disabled' : ''} aria-pressed="${active}"${detail ? ` title="${esc(detail)}"` : ''}><span>${esc(o.name || o.value)}</span>${mark}${meta ? `<small class="model-menu-meta">${esc(meta)}</small>` : ''}<span class="effort-selected-badge model-menu-check" ${active ? 'role="img" aria-label="已选中"' : 'aria-hidden="true"'}>✓</span></button>`;
    }).join('');
    const toggle = hidden > 0
      ? `<div class="model-menu-divider" role="separator"></div><button type="button" class="command-option model-menu-more" data-model-toggle aria-expanded="false"><span class="model-menu-more-label">更多模型 · ${hidden}</span><svg class="lucide model-menu-chevron" aria-hidden="true"><use href="/icons.svg#chevron-down"></use></svg></button>`
      : expanded && models.length > featured.length
        ? '<div class="model-menu-divider" role="separator"></div><button type="button" class="command-option model-menu-more is-expanded" data-model-toggle aria-expanded="true"><span class="model-menu-more-label">收起</span><svg class="lucide model-menu-chevron" aria-hidden="true"><use href="/icons.svg#chevron-down"></use></svg></button>'
        : '';
    $('#model-menu').innerHTML = rows ? `${rows}${toggle}` : '<p class="model-menu-empty">没有可选模型</p>';
  }
  $('#model-menu').onclick = event => {
    const pick = event.target.closest?.('[data-model-pick]');
    if (pick) return void changeModel(pick.dataset.modelPick);
    if (event.target.closest?.('[data-model-toggle]')) {
      event.stopPropagation();
      expanded = !expanded;
      renderModelMenu();
      if (event.detail === 0) $('#model-menu [data-model-toggle]')?.focus({ preventScroll: true });
    }
  };
  function openModels() {
    if (blocked() && selected()?.provider !== 'ccr') return;
    if (state.busy && !state.replyPending && !state.compacting) return toast('请等待当前操作完成');
    const item = selected(), menu = $('#model-menu'), opening = menu.classList.contains('hidden');
    if (opening) { menuRevision++; expanded = false; }
    const revision = menuRevision, conversationCurrent = conversationScope.capture();
    const menuCurrent = () => conversationCurrent() && menuRevision === revision && !menu.classList.contains('hidden');
    if (opening && item) {
      void refreshProfileModels(item);
      if (pricing?.hasReferenceQuota(item) && refreshCredits) void refreshCredits(true, item, true).then(() => {
        if (menuCurrent()) openModels();
      });
    }
    $('#effort-menu').classList.add('hidden');
    $('#speed-menu')?.classList.add('hidden');
    renderModelMenu();
    menu.classList.remove('hidden');
    if (opening && pricing?.hasPrices(item)) void pricing.refresh(item, modelChoices()).then(updated => {
      if (updated && menuCurrent()) renderModelMenu();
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
      // Speed stays with this session; new sessions start at standard speed.
      if (configId !== 'speed') await rememberDefaults(patch);
      if (configId === 'model') rememberRecentModel(item?.provider, value);
    } catch (error) { if (current()) toast(error, { prefix: '默认值保存失败：', suffix: '' }); return; }
    function pendingSelection(previous = {}) {
      const pending = { ...previous };
      if (configId === 'model') {
        pending.model = value; delete pending.effort; delete pending.effortId; delete pending.speed;
        if (patch.reasoningEffort) { pending.effort = patch.reasoningEffort; pending.effortId = effortId; }
      } else if (configId === 'speed') pending.speed = value;
      else { pending.effortId = configId; pending.effort = value; }
      return pending;
    }
    if (!current() || locked()) return;
    if (!sessionId) { closePickers(); await refreshProfileModels(item); if (current()) renderUsage(); return; }
    if (state.busy && (state.replyPending || state.compacting) && !state.applyingModelOptions) {
      const key = queueKey(); if (!key) return;
      const pending = pendingSelection(pendingModelOptions());
      resources.set(key, { pendingModelOptions: pending });
      closePickers(); renderUsage();
      return;
    }
    if (state.busy) return;
    if (pendingModelOptions()) {
      const pending = pendingSelection(pendingModelOptions());
      resources.set(queueKey(), { pendingModelOptions: pending });
      closePickers();
      await applyPendingModelOptions();
      return;
    }
    const targetKey = queueKey();
    if (!await ensureSession(item) || !current() || locked() || (targetKey && queueKey() !== targetKey)) return;
    const pending = pendingSelection();
    resources.set(queueKey(), { pendingModelOptions: pending });
    closePickers();
    await applyPendingModelOptions();
  }
  $('#current-model').onclick = () => {
    if (!$('#model-menu').classList.contains('hidden')) return closePickers();
    openModels();
  };
  $('#current-effort').onclick = () => {
    if (state.busy && !state.replyPending && !state.compacting) return;
    const option = effortOption(state.configOptions);
    if (!effortChoices(option).length) return;
    $('#model-menu').classList.add('hidden');
    $('#speed-menu').classList.add('hidden');
    $('#effort-menu').innerHTML = effortButtons(option, 'data-depth');
    $('#effort-menu').classList.toggle('hidden');
    $('#effort-menu').querySelectorAll('[data-depth]').forEach(b => b.onclick = () => { $('#effort-menu').classList.add('hidden'); void changeModel(b.dataset.depth, option.id); });
  };
  $('#current-speed').onclick = () => {
    if (state.busy && !state.replyPending && !state.compacting) return;
    const option = speedOption(state.configOptions), menu = $('#speed-menu');
    if (!option) return;
    $('#model-menu').classList.add('hidden');
    $('#effort-menu').classList.add('hidden');
    menu.innerHTML = speedButtons(option);
    menu.classList.toggle('hidden');
    menu.querySelectorAll('[data-speed]').forEach(b => b.onclick = () => { menu.classList.add('hidden'); void changeModel(b.dataset.speed, 'speed'); });
  };
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('#model-menu').classList.contains('hidden')) closePickers(); }, true);
  document.addEventListener('click', event => {
    const insideControls = event.target.closest?.('.model-controls')
      || event.composedPath?.().some(node => node.classList?.contains?.('model-controls'));
    if (!insideControls) { $('#effort-menu').classList.add('hidden'); $('#speed-menu').classList.add('hidden'); $('#model-menu').classList.add('hidden'); }
  });

  return { hideModelSurfaces, onModelLock, modelRate, blocked, pendingModelOptions, applyPendingModelOptions, openModels, changeModel };
}
