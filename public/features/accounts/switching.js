import { logicalKey, tabKey } from '../session/tab-layout.js';
import { hashOrder, exhausted, nextAccount, promote, family, usable } from '../../modules/account-pool.js';
import { chooseTransferTarget } from '../../modules/session-transfer.js';
import { providerFor, providers } from '../../../shared/policies/providers.js';
import { $, esc, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { reconcileProfiles } from '../../modules/profile-state.js';
import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';

// Account pool order and cross-agent handoff from the composer and session tabs.
export function createAccountSwitching({ renderAccountUsage, readAccountUsage = () => undefined, state, selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, loadSession, renderList, renderSessions, selectInstance, tabLayout, carryNewDraft, clearChatWork, resetContext, isClearing }) {
  // Pool order is the account list order; promoting persists it like a manual drag.
  let orderSeq = 0, orderInflight = 0, orderConfirmed = [];
  function applyAccountOrder(ids) {
    const byId = new Map(state.instances.map(item => [item.id, item]));
    const ordered = ids.map(id => byId.get(id)).filter(Boolean);
    state.instances = [...ordered, ...state.instances.filter(item => !ordered.includes(item))];
  }
  async function saveAccountOrder(ids) {
    const seq = ++orderSeq;
    if (!orderInflight) orderConfirmed = state.instances.map(item => item.id); // last order known to be saved
    orderInflight++;
    applyAccountOrder(ids); renderList();
    try { await api('/api/order/instances', 'PUT', { ids }); orderConfirmed = ids; }
    catch (error) {
      // Only the newest request may roll back, and to the confirmed order, so overlapping saves cannot restore a stale list.
      if (seq === orderSeq) { applyAccountOrder(orderConfirmed); renderList(); }
      toast(error, { prefix: '账号顺序保存失败：', suffix: '' });
    }
    finally { orderInflight--; }
  }
  const poolAuto = () => browserPreference('pool-auto', '1') !== '0';
  let transferring = false;
  async function transferSession(item, sessionId, targetId, isCurrent, onActivate, mode = 'handoff') {
    if (transferring || isClearing(item)) return false;
    transferring = true;
    const activity = activityFor(`${item.id}:${sessionId}`);
    const button = $('#transfer-chat'); button.disabled = true; activity.busy = true;
    state.queueMayContinue = false;
    try {
      await composerDefaults.flush(item);
      if (!await resources.flush()) throw new Error('草稿或队列尚未保存，请重试');
      if (!isCurrent()) return false;
      button.textContent = '切换中…';
      const result = await api(`/api/instances/${item.id}/transfer`, 'POST', { sessionId, targetId, mode });
      if (mode === 'handoff') {
        const entry = result.profiles.find(p => p.id === result.targetId)?.conversations?.find(row => row.sessionId === result.sessionId);
        if (entry) tabLayout.replace(tabKey(item.id, sessionId), logicalKey(result.targetId, entry));
      } else {
        clearChatWork(item.id, sessionId);
        tabLayout.replace(tabKey(item.id, sessionId), tabKey(result.targetId, result.sessionId));
      }
      const profiles = mode === 'handoff' ? result.profiles : (await api('/api/state')).instances;
      const activate = isCurrent();
      const updates = new Map(profiles.map(profile => [profile.id, profile]));
      const incoming = mode === 'handoff' ? state.instances.map(profile => updates.get(profile.id) || profile) : profiles;
      state.instances = reconcileProfiles(state.instances, incoming); resources.hydrate();
      const sourceRemoved = mode === 'move' && item.sessionId === sessionId;
      const viewingRemoved = sourceRemoved && selected()?.id === item.id && selected()?.sessionId === sessionId;
      if (sourceRemoved) item.sessionId = updates.get(item.id)?.sessionId || null;
      activity.busy = false;
      if (activate) {
        const target = state.instances.find(profile => profile.id === result.targetId);
        if (target) target.sessionId = result.sessionId;
        selectInstance(result.targetId);
        focusPromptInput();
        onActivate?.();
      }
      else if (viewingRemoved) await loadSession(item.sessionId);
      return true;
    } catch (error) { if (isCurrent()) toast(error, { prefix: '切换账号失败：', suffix: '' }); return false; }
    finally { transferring = false; activity.busy = false; button.textContent = '迁移会话'; renderSessions(); }
  }
  $('#transfer-chat').onclick = async () => {
    if (state.busy || state.queueDraining) return toast('请先停止当前任务');
    const item = selected(), sessionId = item?.sessionId;
    if (!sessionId) return;
    const targets = state.instances.filter(profile => profile.id !== item.id && usable(profile));
    if (!targets.length) return toast('请先添加另一份配置');
    const isCurrent = conversationScope.capture();
    const targetId = await chooseTransferTarget(targets, renderAccountUsage);
    if (!targetId || !isCurrent()) return;
    // A manual pick moves the account to the front of the pool.
    if (await transferSession(item, sessionId, targetId, isCurrent, undefined, 'move')) void saveAccountOrder(promote(state.instances.map(x => x.id), targetId));
  };
  // Composer CLI / account pickers reuse a linked native conversation when one exists.
  // The pickers never block: while the session is busy a pick is remembered and applied as soon as it goes idle.
  let pending = null, pendingTimer = null; // { itemId, sessionId, targetId, kind }
  let switching = null;
  const idle = () => !state.busy && !state.queueDraining && !state.replyPending && !state.compacting && !transferring && !isClearing(selected());
  const unavailable = profile => profile.proxyConfigured && profile.proxyEnabled === false ? '代理已暂停' : exhausted(profile, readAccountUsage(profile.id)) ? '额度用尽' : '';
  function clearPending() { pending = null; clearInterval(pendingTimer); pendingTimer = null; renderChatTarget(); }
  function settlePending() {
    if (!pending) return;
    const item = selected(), target = state.instances.find(profile => profile.id === pending.targetId);
    // Dropped silently when the user moved on to another session or the target stopped being usable.
    if (!pending.current() || !item || item.id !== pending.itemId || item.sessionId !== pending.sessionId || !target || (pending.kind !== 'tab' && unavailable(target))) return clearPending();
    if (!idle()) return;
    const sessionId = pending.sessionId;
    clearPending();
    void transferSession(item, sessionId, target.id, conversationScope.capture()).then(ok => { if (ok) void saveAccountOrder(promote(state.instances.map(x => x.id), target.id)); });
  }
  async function switchChatAccount(target, kind = 'account') {
    const item = selected();
    if (!item || !target) return;
    if (target.id === item.id) { if (pending) clearPending(); return; }
    const sessionId = item.sessionId;
    if (!sessionId) {
      carryNewDraft(target.id);
      target.sessionId = null;
      selectInstance(target.id);
      void saveAccountOrder(promote(state.instances.map(x => x.id), target.id));
      return;
    }
    if (!idle()) {
      pending = { itemId: item.id, sessionId, targetId: target.id, kind, current: conversationScope.capture() };
      clearInterval(pendingTimer); pendingTimer = setInterval(settlePending, 400);
      renderChatTarget();
      return;
    }
    if (pending) clearPending();
    if (!await transferSession(item, sessionId, target.id, conversationScope.capture())) return;
    void saveAccountOrder(promote(state.instances.map(x => x.id), target.id));
  }
  function switchLinkedTab(profileId, sessionId) {
    const item = selected(), target = state.instances.find(profile => profile.id === profileId);
    const group = item?.conversations?.find(row => row.sessionId === item.sessionId)?.handoffGroup;
    if (!group || target?.conversations?.find(row => row.sessionId === sessionId)?.handoffGroup !== group) return false;
    void switchChatAccount(target, 'tab');
    return true;
  }
  function renderChatTarget() {
    const item = selected();
    const activeSwitch = switching?.current() ? switching : null;
    const shown = activeSwitch?.target;
    const cli = providerFor(shown || item || {});
    const target = pending?.current() && item && pending.itemId === item.id ? state.instances.find(profile => profile.id === pending.targetId) : null;
    const busyKind = kind => activeSwitch?.kind === kind || (target && pending.kind === kind);
    const swap = '<svg class="lucide switch-icon" aria-hidden="true"><use href="/icons.svg#arrow-right-left"></use></svg>';
    $('#cli-select').innerHTML = item ? `<img class="provider-icon ${esc(cli.id)}-icon" src="${esc(cli.icon)}" alt="${esc(cli.name)}">${busyKind('cli') ? swap : ''}` : '—';
    $('#cli-select').classList.toggle('is-switching', !!item && busyKind('cli'));
    $('#cli-select').title = item ? `CLI：${cli.name}（点击切换）` : '切换 CLI';
    $('#account-select').innerHTML = item ? `${esc(target ? `${item.name} → ${target.name}` : (shown || item).name)}${busyKind('account') ? swap : ''}` : '—';
    $('#account-select').classList.toggle('is-switching', !!item && busyKind('account'));
    $('#cli-select').disabled = $('#account-select').disabled = !item;
    $('#cli-select').setAttribute('aria-busy', String(!!item && busyKind('cli'))); $('#account-select').setAttribute('aria-busy', String(!!item && busyKind('account')));
    $('#account-select').title = !item ? '切换账号' : target ? `任务完成后切换到 ${target.name}（再次选择当前账号可取消）` : `账号：${item.name}（点击切换）`;
  }
  function openTargetMenu(kind) {
    const menu = $('#target-menu'), item = selected();
    if (!item) return;
    if (!menu.classList.contains('hidden') && menu.dataset.kind === kind) return menu.classList.add('hidden');
    const all = state.instances.filter(profile => !profile.archived);
    const group = item.conversations?.find(row => row.sessionId === item.sessionId)?.handoffGroup;
    const linked = profile => group && profile.conversations?.some(row => row.handoffGroup === group);
    const pick = list => list.find(p => linked(p) && !unavailable(p)) || list.find(p => !unavailable(p));
    let rows;
    if (kind === 'cli') {
      const families = [...new Set(all.map(family))];
      rows = families.map(id => {
        const members = all.filter(p => family(p) === id), mine = id === family(item), best = pick(members);
        return { label: providers[id]?.name || id, icon: providers[id]?.icon, active: mine, hint: mine ? '' : !best ? '无可用账号' : linked(best) ? '继续已有会话' : '', disabled: !mine && !best, target: mine ? null : best, pick: () => mine ? undefined : switchChatAccount(best, 'cli') };
      });
    } else {
      rows = all.filter(p => family(p) === family(item)).map(p => {
        const mine = p.id === item.id, reason = mine ? '' : unavailable(p), queued = pending?.current() && pending.targetId === p.id;
        return { label: p.name, target: p, active: mine, hint: queued ? '完成后切换' : reason || (!mine && linked(p) ? '继续已有会话' : ''), disabled: !!reason, pick: () => switchChatAccount(p) };
      });
    }
    const note = !idle() && item.sessionId ? '<div class="target-note">任务进行中：选择后将在完成时自动切换</div>' : '';
    menu.dataset.kind = kind;
    menu.innerHTML = rows.map((row, i) => `<button type="button" class="command-option" data-row="${i}" aria-pressed="${row.active}" ${row.disabled ? 'disabled' : ''}>${row.icon ? `<img class="provider-icon" src="${esc(row.icon)}" alt=""> ` : ''}<span>${esc(row.label)}</span>${row.hint ? `<small class="target-hint">${esc(row.hint)}</small>` : ''}</button>`).join('') + note || '<span class="muted">无可选项</span>';
    if (item.sessionId) {
      menu.insertAdjacentHTML('beforeend', '<button type="button" class="command-option" data-reset-context>重置当前账户上下文</button>');
      menu.querySelector('[data-reset-context]').onclick = () => { menu.classList.add('hidden'); void resetContext(); };
    }
    menu.querySelectorAll('[data-row]').forEach(b => b.onclick = () => {
      menu.classList.add('hidden');
      const row = rows[+b.dataset.row];
      if (row.active) return void row.pick();
      const choice = { kind, target: row.target, current: conversationScope.capture() };
      switching = choice; renderChatTarget();
      void Promise.resolve(row.pick()).finally(() => {
        if (switching === choice) { switching = null; renderChatTarget(); }
      });
    });
    menu.classList.remove('hidden');
  }
  $('#cli-select').onclick = () => openTargetMenu('cli');
  $('#account-select').onclick = () => openTargetMenu('account');
  document.addEventListener('keydown', event => { if (event.key === 'Escape') $('#target-menu').classList.add('hidden'); });
  document.addEventListener('click', event => { if (!event.target.closest('.chat-target')) $('#target-menu').classList.add('hidden'); });
  // When the chat account's allowance is gone, move the idle session to the next usable account of the same CLI.
  let autoSwitching = false;
  const failedSwitch = new Set(); // `${profile}:${session}>${target}` pairs that already failed
  async function maybeAutoSwitch(item) {
    if (autoSwitching || !poolAuto() || item.id !== state.selected || !item.sessionId || !idle()) return;
    if (!exhausted(item, readAccountUsage(item.id))) return;
    const key = `${item.id}:${item.sessionId}`;
    const target = nextAccount(state.instances.filter(p => !failedSwitch.has(`${key}>${p.id}`)), item, readAccountUsage);
    if (!target) return;
    autoSwitching = true;
    try {
      const isCurrent = conversationScope.capture();
      const transferred = await transferSession(item, item.sessionId, target.id, isCurrent,
        () => toast(`${item.name} 额度已用尽，已切换到 ${target.name}`));
      if (!transferred && isCurrent()) failedSwitch.add(`${key}>${target.id}`);
    } finally { autoSwitching = false; }
  }
  $('#pool-sort').onclick = () => {
    const ordered = hashOrder(state.machineId || '', state.instances).map(item => item.id);
    void saveAccountOrder(ordered);
  };
  $('#pool-auto').checked = poolAuto();
  $('#pool-auto').onchange = () => rememberBrowserPreference('pool-auto', $('#pool-auto').checked ? '1' : '0');
  return { renderChatTarget, maybeAutoSwitch, switchLinkedTab };
}
