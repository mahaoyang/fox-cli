import { captureNotificationScope, notificationIsCurrent, scopedNotificationError } from './notifications.js';
export const icon = name => `<svg class="lucide" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`;
export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastTimer, lastToast = '', lastToastAt = 0;
export function dismissToast() {
  clearTimeout(toastTimer);
  $('#toast')?.classList.add('hidden');
  document.querySelectorAll('.inline-feedback').forEach(el => el.remove());
}
export function toast(value, action) {
  if (value?.feedbackHandled || !notificationIsCurrent(value?.notificationScope)) return;
  const message = value instanceof Error ? value.message : String(value || '');
  const text = `${action?.prefix || ''}${message}${action?.suffix || ''}`;
  if (!text || document.hidden) return;
  const now = Date.now();
  if (text === lastToast && now - lastToastAt < 8000) return;
  // Keep one visible notice stable rather than continuously replacing it.
  const host = document.querySelector('.modal:not(.hidden) .modal-card, .modal:not(.hidden) .modal-content') || document.querySelector('.composer-wrap');
  const el = host ? document.createElement('div') : $('#toast');
  if (!el) return;
  if (host) {
    host.querySelector('.inline-feedback')?.remove();
    el.className = 'inline-feedback settings-note';
    host.append(el);
  } else if (!el.classList.contains('hidden')) return;
  lastToast = text; lastToastAt = now;
  el.textContent = text;
  el.setAttribute('role', 'status');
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
  if (host) {
    const close = document.createElement('button'); close.className = 'text-button'; close.textContent = '关闭'; close.onclick = () => el.remove(); el.append(close);
  } else toastTimer = setTimeout(dismissToast, action?.run ? 7000 : 4000);
}

// Serialize confirmations so simultaneous ACP requests never overwrite each other.
let confirmationChain = Promise.resolve();
export function confirmAction({ title, body, confirmLabel = '确定', cancelLabel = '取消', danger = false, collect }) {
  const show = () => new Promise(resolve => {
    const previous = document.activeElement;
    const modal = document.createElement('div');
    modal.className = 'modal app-confirm';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'app-confirm-title');
    modal.innerHTML = `<div class="modal-backdrop"></div><div class="modal-card"><div class="modal-head"><h2 id="app-confirm-title">${esc(title)}</h2></div><div class="modal-content">${body}</div><div class="modal-footer"><button class="secondary-button" data-cancel>${esc(cancelLabel)}</button><button class="${danger ? 'danger-button' : 'primary-button'}" data-confirm>${esc(confirmLabel)}</button></div></div>`;
    let done = false;
    const finish = value => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      if (previous?.isConnected) previous.focus();
      resolve(value);
    };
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
    modal.querySelector('.modal-backdrop').onclick = () => finish(false);
    document.body.append(modal);
    document.addEventListener('keydown', onKey, true);
    modal.querySelector('[data-cancel]').focus();
  });
  const result = confirmationChain.then(show);
  confirmationChain = result.catch(() => false);
  return result;
}
