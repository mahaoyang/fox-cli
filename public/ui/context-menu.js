// Right-click menu shared by session tabs and file links. `entries` are [action, icon, label] or null for a separator.
export function createContextMenu({ id, entries, onAction, beforeOpen }) {
  let menu, owner;
  function close() {
    if (!owner) return;
    owner.classList.remove('is-menu-open');
    owner = null;
    menu.classList.add('hidden');
  }
  function build() {
    menu = document.createElement('div');
    menu.id = id; menu.className = 'tab-menu hidden'; menu.setAttribute('role', 'menu');
    menu.innerHTML = entries.map(entry => {
      if (!entry) return '<hr>';
      const [action, icon, label] = entry;
      return `<button type="button" role="menuitem" data-action="${action}"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg><span>${label}</span></button>`;
    }).join('');
    menu.oncontextmenu = event => event.preventDefault();
    menu.onclick = event => {
      const action = event.target.closest('[data-action]')?.dataset.action, target = owner;
      if (!action || !target) return;
      close();
      onAction(action, target);
    };
    document.body.append(menu);
    document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) close(); }, true);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !owner) return;
      const target = owner;
      event.stopPropagation(); close(); target.focus();
    }, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
  }
  function open(target, event) {
    close();
    if (!menu) build();
    beforeOpen?.(menu, target);
    owner = target;
    target.classList.add('is-menu-open');
    menu.classList.remove('hidden');
    // The menu key reports no pointer position; anchor to the target instead.
    const rect = target.getBoundingClientRect(), pointer = event.button === 2;
    const x = pointer ? event.clientX + 2 : rect.left + 20, y = pointer ? event.clientY + 2 : rect.bottom + 2;
    // Start on a whole device pixel, or fractional scaling blurs the rows and shifts icons against text.
    const snap = value => Math.round(value * devicePixelRatio) / devicePixelRatio;
    menu.style.left = `${snap(Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)))}px`;
    menu.style.top = `${snap(Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)))}px`;
    if (!pointer) menu.querySelector('button').focus();
  }
  return { open, close, closeIfDetached: () => { if (owner && !owner.isConnected) close(); } };
}
