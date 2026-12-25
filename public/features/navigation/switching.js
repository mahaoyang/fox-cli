import { logicalKey, tabKey } from './tab-layout.js';
import { hashOrder, exhausted, nextAccount, family } from './account-pool.js';
import { createAccountOrder } from './account-order.js';
import { createPendingSwitch } from './pending-switch.js';
import { providerFor, providers } from '../../../shared/policies/providers.js';
import { $, esc, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { reconcileProfiles } from '../../core/profile-state.js';
import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';

// Cross-agent handoff from the composer and session tabs.
export function createAccountSwitching({ readAccountUsage = () => undefined, state, selected, activityFor, composerDefaults, conversationScope, resources, focusPromptInput, renderList, renderSessions, selectInstance, tabLayout, carryNewDraft, resetContext, isClearing, isSubmitting }) {
  const accountOrder = createAccountOrder({ state, renderList });
  const poolAuto = () => browserPreference('pool-auto', '1') !== '0';
  async function transferSession(item, sessionId, targetId, isCurrent, onActivate) {
    const activity = activityFor(`${item.id}:${sessionId}`);
    activity.busy = true;
    state.queueMayContinue = false;
    try {
      await composerDefaults.flush(item);
      if (!await resources.flush(`${item.id}:${sessionId}`)) throw new Error('草稿或队列尚未保存，请重试');
      if (!isCurrent()) return false;
      const result = await api(`/api/instances/${item.id}/transfer`, 'POST', { sessionId, targetId, mode: 'handoff' });
      const entry = result.profiles.find(p => p.id === result.targetId)?.conversations?.find(row => row.sessionId === result.sessionId);
      if (entry) tabLayout.replace(tabKey(item.id, sessionId), logicalKey(result.targetId, entry));
      const activate = isCurrent();
      const updates = new Map(result.profiles.map(profile => [profile.id, profile]));
      state.instances = reconcileProfiles(state.instances, state.instances.map(profile => updates.get(profile.id) || profile)); resources.hydrate();
      activity.busy = false;
      if (activate) {
        const target = state.instances.find(profile => profile.id === result.targetId);
        if (target) target.sessionId = result.sessionId;
        selectInstance(result.targetId);
        focusPromptInput();
        onActivate();
      }
      return true;
    } catch (error) { if (isCurrent()) toast(error, { prefix: '切换账号失败：', suffix: '' }); return false; }
    finally { activity.busy = false; renderSessions(); }
  }
  // Composer CLI / account pickers reuse a linked native conversation when one exists.
  // The pickers never block: while the session is busy a pick is remembered and applied as soon as it goes idle.
  let switching = null;
  const idle = () => !state.busy && !state.queueDraining && !state.replyPending && !state.compacting && !moving && !isClearing(selected()) && !isSubmitting(selected());
  const unavailable = profile => profile.proxyConfigured && profile.proxyEnabled === false ? '代理已暂停' : '';
  // Reported quota can lag behind the real one, so it ranks and labels accounts but never blocks a pick.
  const spent = profile => exhausted(profile, readAccountUsage(profile.id));
  const pickedSpent = new Set(); // accounts the user chose although they read as spent; automatic switching leaves them alone
  const pending = createPendingSwitch({
    selected, captureView: conversationScope.capture, isIdle: idle, onChange: () => renderChatTarget(),
    findTarget: (id, kind) => state.instances.find(profile => profile.id === id && (kind === 'tab' || !unavailable(profile))),
    // Without a session the first message was never sent, so its restored draft follows the pick.
    onApply: (item, sessionId, target) => sessionId ? void moveSession(item, sessionId, target) : moveNewDraft(target),
  });
  // A started transfer cannot be recalled. A pick made meanwhile, including the source account, is applied when it lands.
  let moving = null; // { target, current, next }
  async function moveSession(item, sessionId, target, { automatic = false } = {}) {
    if (moving || isClearing(item)) return false;
    const move = moving = { target, current: conversationScope.capture(), next: null };
    let landed = false;
    const ok = await transferSession(item, sessionId, target.id, move.current, () => {
      landed = true;
      if (automatic) toast(`${item.name} 额度已用尽，已切换到 ${target.name}`);
    });
    const stayed = landed || move.current();
    moving = null;
    if (ok && !automatic) void accountOrder.moveToFront(target.id);
    if (stayed && move.next) await switchChatAccount(state.instances.find(profile => profile.id === move.next.id), move.next.kind);
    return ok;
  }
  function moveNewDraft(target) {
    carryNewDraft(target.id);
    target.sessionId = null;
    selectInstance(target.id);
    void accountOrder.moveToFront(target.id);
  }
  async function switchChatAccount(target, kind = 'account') {
    const item = selected();
    if (!item || !target) return;
    if (spent(target) && target.id !== item.id) pickedSpent.add(target.id);
    if (moving?.current()) { moving.next = { id: target.id, kind }; return renderChatTarget(); }
    if (target.id === item.id) return pending.clear();
    const sessionId = item.sessionId;
    if (!sessionId && !isSubmitting(item)) return moveNewDraft(target);
    if (!idle()) return pending.remember(item, target, kind);
    pending.clear();
    await moveSession(item, sessionId, target);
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
    const pick = pending.current();
    const target = pick && item && pick.itemId === item.id ? state.instances.find(profile => profile.id === pick.targetId) : null;
    const busyKind = kind => activeSwitch?.kind === kind || (target && pick.kind === kind);
    const swap = '<svg class="lucide switch-icon" aria-hidden="true"><use href="/icons.svg#arrow-right-left"></use></svg>';
    $('#cli-select').innerHTML = item ? `<img class="provider-icon ${esc(cli.id)}-icon" src="${esc(cli.icon)}" alt="${esc(cli.name)}">${busyKind('cli') ? swap : ''}` : '—';
    $('#cli-select').classList.toggle('is-switching', !!item && busyKind('cli'));
    $('#cli-select').title = item ? cli.name : '切换 CLI';
    $('#account-select').innerHTML = item ? `${esc(target ? `${item.name} → ${target.name}` : (shown || item).name)}${busyKind('account') ? swap : ''}` : '—';
    $('#account-select').classList.toggle('is-switching', !!item && busyKind('account'));
    $('#cli-select').disabled = $('#account-select').disabled = !item;
    $('#cli-select').setAttribute('aria-busy', String(!!item && busyKind('cli'))); $('#account-select').setAttribute('aria-busy', String(!!item && busyKind('account')));
    $('#account-select').title = !item ? '切换账号' : target ? `任务完成后切换到 ${target.name}\n再选一次当前账号可取消` : item.name;
  }
  function openTargetMenu(kind) {
    const menu = $('#target-menu'), item = selected();
    if (!item) return;
    if (!menu.classList.contains('hidden') && menu.dataset.kind === kind) return menu.classList.add('hidden');
    const all = state.instances.filter(profile => !profile.archived);
    const group = item.conversations?.find(row => row.sessionId === item.sessionId)?.handoffGroup;
    const linked = profile => group && profile.conversations?.some(row => row.handoffGroup === group);
    const best = list => {
      const open = list.filter(p => !unavailable(p)), funded = open.filter(p => !spent(p));
      return funded.find(linked) || funded[0] || open.find(linked) || open[0];
    };
    const hintFor = profile => [spent(profile) && '额度可能已用完', linked(profile) && '继续已有会话'].filter(Boolean).join(' · ');
    const pick = pending.current(), waiting = pick && state.instances.find(profile => profile.id === pick.targetId);
    const mineHint = waiting ? '取消切换' : moving?.current() ? '切换后返回' : '';
    let rows;
    if (kind === 'cli') {
      const families = [...new Set(all.map(family))];
      rows = families.map(id => {
        const members = all.filter(p => family(p) === id), mine = id === family(item), choice = best(members);
        return { label: providers[id]?.name || id, icon: providers[id]?.icon, active: mine, hint: mine ? mineHint : waiting && id === family(waiting) ? '完成后切换' : !choice ? '无可用账号' : hintFor(choice), disabled: !mine && !choice, target: mine ? null : choice, pick: () => switchChatAccount(mine ? item : choice, 'cli') };
      });
    } else {
      rows = all.filter(p => family(p) === family(item)).map(p => {
        const mine = p.id === item.id, reason = mine ? '' : unavailable(p), queued = waiting === p;
        return { label: p.name, target: p, active: mine, hint: queued ? '完成后切换' : reason || (mine ? mineHint : hintFor(p)), disabled: !!reason, pick: () => switchChatAccount(p) };
      });
    }
    const note = !idle() && (item.sessionId || isSubmitting(item)) ? '<div class="target-note">当前任务完成后切换</div>' : '';
    menu.dataset.kind = kind;
    menu.innerHTML = rows.map((row, i) => `<button type="button" class="command-option" data-row="${i}" aria-pressed="${row.active}" ${row.disabled ? 'disabled' : ''}>${row.icon ? `<img class="provider-icon" src="${esc(row.icon)}" alt=""> ` : ''}<span>${esc(row.label)}</span>${row.hint ? `<small class="target-hint">${esc(row.hint)}</small>` : ''}${row.active ? '<svg class="lucide row-check" aria-hidden="true"><use href="/icons.svg#check"></use></svg>' : ''}</button>`).join('') + note || '<span class="muted">无可选项</span>';
    if (item.sessionId) {
      menu.insertAdjacentHTML('beforeend', '<div class="model-menu-divider" role="separator"></div><button type="button" class="command-option" data-reset-context><svg class="lucide" aria-hidden="true"><use href="/icons.svg#rotate-ccw"></use></svg><span>重置上下文</span></button>');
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
    if (!spent(item)) return void pickedSpent.delete(item.id);
    if (pickedSpent.has(item.id)) return;
    const key = `${item.id}:${item.sessionId}`;
    const target = nextAccount(state.instances.filter(p => !failedSwitch.has(`${key}>${p.id}`)), item, readAccountUsage);
    if (!target) return;
    autoSwitching = true;
    try {
      const isCurrent = conversationScope.capture();
      const transferred = await moveSession(item, item.sessionId, target, { automatic: true });
      if (!transferred && isCurrent()) failedSwitch.add(`${key}>${target.id}`);
    } finally { autoSwitching = false; }
  }
  $('#pool-sort').onclick = () => {
    const ordered = hashOrder(state.machineId || '', state.instances).map(item => item.id);
    void accountOrder.save(ordered);
  };
  $('#pool-auto').checked = poolAuto();
  $('#pool-auto').onchange = () => rememberBrowserPreference('pool-auto', $('#pool-auto').checked ? '1' : '0');
  return { renderChatTarget, maybeAutoSwitch, switchLinkedTab, keepPendingForCreated: pending.keepForCreated };
}
