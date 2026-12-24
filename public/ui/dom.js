import { configureNotifications, syncNotificationScope, captureNotificationScope, notificationIsCurrent, scopedNotificationError } from '../core/notifications.js';
export const icon = name => `<svg class="lucide" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`;
export const $ = s => document.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  // Large files may still be read after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
let toastTimer, lastToast = '', lastToastAt = 0;
// Every notice shows in one slot (#toast) in the title bar, right of the window title.
export function dismissToast() {
  clearTimeout(toastTimer);
  const el = $('#toast');
  if (el) { el.classList.add('hidden'); el.replaceChildren(); }
}
export function toast(value, action) {
  if (value?.feedbackHandled || !notificationIsCurrent(value?.notificationScope)) return;
  const message = value instanceof Error ? value.message : String(value || '');
  const text = `${action?.prefix || ''}${message}${action?.suffix || ''}`;
  if (!text || document.hidden) return;
  const now = Date.now();
  if (text === lastToast && now - lastToastAt < 8000) return;
  const el = $('#toast');
  if (!el) return;
  lastToast = text; lastToastAt = now;
  clearTimeout(toastTimer);
  el.replaceChildren(text);
  if (action?.run) {
    const scope = captureNotificationScope();
    const button = document.createElement('button'); button.className = 'text-button'; button.textContent = action.label;
    button.onclick = async () => {
      if (!notificationIsCurrent(scope)) return dismissToast();
      button.disabled = true;
      try { await action.run(); dismissToast(); }
      catch (error) { dismissToast(); toast(scopedNotificationError(error, scope)); }
    };
    el.append(button);
  }
  el.classList.remove('hidden');
  toastTimer = setTimeout(dismissToast, action?.run ? 7000 : 4000);
}

// Retain the painted content through the exit, unless the same dialog has already reopened.
export function hideModal(modal, afterExit) {
  modal.classList.add('hidden');
  const leaving = modal.getAnimations().find(animation => animation.transitionProperty === 'display');
  if (!leaving) return afterExit();
  void leaving.finished.then(() => {
    if (modal.classList.contains('hidden')) afterExit();
  }, () => {
    if (getComputedStyle(modal).display === 'none') afterExit();
  });
}

// A dialog created on demand gives up its identity immediately, even during the exit.
export function dismissModal(modal) {
  modal.inert = true;
  for (const name of ['id', 'role', 'aria-modal', 'aria-labelledby']) modal.removeAttribute(name);
  hideModal(modal, () => modal.remove());
}

// Serialize confirmations so simultaneous ACP requests never overwrite each other.
let confirmationChain = Promise.resolve();
export function confirmAction({ title, body, confirmLabel = '确定', cancelLabel = '取消', danger = false, collect, signal }) {
  const show = () => new Promise(resolve => {
    if (signal?.aborted) return resolve(false);
    const previous = document.activeElement;
    const modal = document.createElement('div');
    modal.className = 'modal app-confirm';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'app-confirm-title');
    modal.innerHTML = `<div class="modal-backdrop"></div><div class="modal-card"><div class="modal-head"><h2 id="app-confirm-title">${esc(title)}</h2></div><div class="modal-content">${body}</div><div class="modal-footer"><button class="secondary-button" data-cancel>${esc(cancelLabel)}</button><button class="${danger ? 'danger-button' : 'primary-button'}" data-confirm>${esc(confirmLabel)}</button></div></div>`;
    let done = false;
    const finish = (value, restoreFocus = true) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      signal?.removeEventListener('abort', onAbort);
      modal.querySelector('#app-confirm-title').removeAttribute('id');
      dismissModal(modal);
      if (restoreFocus && previous?.isConnected) previous.focus();
      resolve(value);
    };
    const onAbort = () => finish(false, false);
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(false); }
      if (event.key === 'Tab') {
        const buttons = [...modal.querySelectorAll('button,input,textarea,select')];
        const next = event.shiftKey ? -1 : 1;
        const index = buttons.indexOf(document.activeElement);
        event.preventDefault(); buttons[(index + next + buttons.length) % buttons.length].focus();
      }
    };
    modal.querySelector('[data-cancel]').onclick = () => finish(false);
    modal.querySelector('[data-confirm]').onclick = () => finish(collect ? collect(modal) : true);
    for (const button of modal.querySelectorAll('button[data-confirm-choice]')) {
      button.onclick = () => finish(button.dataset.confirmChoice);
    }
    modal.querySelector('.modal-backdrop').onclick = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    document.body.append(modal);
    document.addEventListener('keydown', onKey, true);
    modal.querySelector('[data-cancel]').focus();
  });
  const result = confirmationChain.then(show);
  confirmationChain = result.catch(() => false);
  return result;
}

// Modals mounted after startup participate in the same scope as the core dialogs.
export function observeNotificationScope(selection) {
  configureNotifications(() => JSON.stringify([
    ...selection(),
    [...document.querySelectorAll('.modal[id]:not(.hidden)')].map(el => el.id),
  ]), dismissToast);
  const observer = new MutationObserver(syncNotificationScope);
  const observeModal = modal => observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
  for (const modal of document.querySelectorAll('.modal')) observeModal(modal);
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.matches?.('.modal')) observeModal(node);
      node.querySelectorAll?.('.modal').forEach(observeModal);
    }
    syncNotificationScope();
  }).observe(document.body, { childList: true });
  document.addEventListener('visibilitychange', dismissToast);
}
