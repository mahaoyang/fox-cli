import { initChatSplitter } from './chat-splitter.js';
import { $ } from '../../ui/dom.js';

export function initLayout() {
  initComposerFooter();

  // Management menus dismiss without taking space from the conversation.
  const managementMenus = [...document.querySelectorAll('.directory-menu')];
  document.addEventListener('click', event => {
    for (const menu of managementMenus) if (!menu.contains(event.target) || (menu.matches('.directory-menu') && event.target.closest('button'))) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') for (const menu of managementMenus) menu.open = false;
  });

  function setChatFullscreen(enabled) {
    $('.app-shell').classList.toggle('chat-is-fullscreen', enabled);
    if (enabled) for (const menu of managementMenus) menu.open = false;
    $('.chat-panel').classList.toggle('chat-fullscreen', enabled);
    const button = $('#chat-fullscreen');
    button.setAttribute('aria-pressed', String(enabled));
    button.title = enabled ? '退出全屏 (Esc)' : '全屏对话';
    button.setAttribute('aria-label', button.title);
    button.querySelector('use').setAttribute('href', enabled ? '/icons.svg#x' : '/icons.svg#maximize');
  }
  $('#chat-fullscreen').onclick = () => setChatFullscreen(!$('.chat-panel').classList.contains('chat-fullscreen'));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && $('.chat-panel').classList.contains('chat-fullscreen')) {
      setChatFullscreen(false);
      $('#chat-fullscreen').focus();
    }
  });

  const transcript = $('.chat-body');
  initChatSplitter({ transcript, alignRail: $('#chat-align') });
  new ResizeObserver(entries => {
    transcript.style.setProperty('--composer-height', `${entries[0].target.getBoundingClientRect().height}px`);
  }).observe($('.composer-wrap'));

}

// Hints never reserve width or force the functional controls to wrap.
function initComposerFooter() {
  const footer = $('.composer-bottom');
  const status = footer.querySelector('.usage-status');
  const hint = footer.querySelector('.composer-hint');
  const names = status.querySelectorAll('#account-select, #model-label, #model-rate, #effort-label');
  // Measure a multiplier in the button's actual font.
  const rate = status.querySelector('#model-rate');
  const sample = document.createElement('span');
  sample.className = 'model-rate-sample';
  sample.textContent = '0.08×';
  sample.setAttribute('aria-hidden', 'true');
  rate.after(sample);
  const measureRate = () => {
    rate.style.setProperty('--name-max', sample.getBoundingClientRect().width + 'px');
  };
  measureRate();
  new ResizeObserver(measureRate).observe(sample);
  const updateFades = () => {
    for (const name of names) name.classList.toggle('is-overflowing', name.scrollWidth > name.clientWidth);
  };
  // Fixed-width buttons can change text without triggering ResizeObserver.
  const changes = new MutationObserver(updateFades);
  for (const name of names) changes.observe(name, { childList: true, characterData: true, subtree: true });
  // Group spacing belongs between groups, so each wrapped row is pulled back by its first item's margin.
  const alignRows = () => {
    const items = [...status.children].filter(item => item.offsetWidth > 0);
    const tops = items.map(item => item.getBoundingClientRect().top);
    let rowTop = -Infinity, shift = 0;
    items.forEach((item, i) => {
      const starts = tops[i] - rowTop >= 12;
      if (starts) {
        rowTop = tops[i];
        const iconPadding = item.matches('.composer-action, .session-channel-controls') ? 3 : 0;
        shift = i ? -parseFloat(getComputedStyle(item).marginInlineStart) - iconPadding : 0;
      }
      item.classList.toggle('starts-row', starts);
      item.style.setProperty('--row-shift', shift + 'px');
    });
  };
  // Footer menus open rightwards from their button; near the right edge they slide back into the pane.
  const menus = [...status.querySelectorAll('.effort-menu')];
  const keepMenusInside = () => {
    const pane = footer.closest('.chat-body').getBoundingClientRect(), gap = 8;
    for (const menu of menus) {
      if (!menu.offsetWidth) continue;
      const rect = menu.getBoundingClientRect(), shift = parseFloat(menu.style.getPropertyValue('--menu-shift')) || 0;
      const left = rect.left - shift;
      const next = Math.min(0, Math.max(pane.right - gap - rect.width - left, pane.left + gap - left));
      if (Math.abs(next - shift) > .5) menu.style.setProperty('--menu-shift', next + 'px');
    }
  };
  const update = () => {
    updateFades();
    alignRows();
    keepMenusInside();
    const hintRect = hint.getBoundingClientRect();
    const footerRect = footer.getBoundingClientRect();
    const items = [...status.children].map(item => item.getBoundingClientRect()).filter(rect => rect.width > 0);
    const singleRow = items.every(rect => Math.abs(rect.top - items[0].top) < 12);
    const fits = hintRect.width <= footerRect.width && items.every(rect => rect.right + 8 <= hintRect.left);
    hint.classList.toggle('is-visible', singleRow && fits);
  };
  const observer = new ResizeObserver(update);
  for (const element of [footer, status, hint, ...status.children, ...names, ...menus]) observer.observe(element);
  document.fonts?.ready.then(update);
  update();
}
