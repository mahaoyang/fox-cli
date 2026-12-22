import { cliCommands, searchCommands } from '../../../shared/policies/commands.js';
export { cliCommands, searchCommands };

export function initSlashSearch({ input, commands, providerName }) {
  const menu = document.createElement('div');
  menu.id = 'slash-search'; menu.className = 'slash-search hidden';
  input.closest('.composer').append(menu);
  input.setAttribute('aria-controls', 'slash-options');
  input.setAttribute('aria-autocomplete', 'list');
  let candidates = [], active = 0;
  function close() {
    menu.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
  }
  function choose(index) {
    if (!candidates[index]) return;
    input.value = candidates[index].name + ' ';
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event('input', { bubbles: true })); close();
  }
  function paint() {
    menu.replaceChildren();
    const heading = document.createElement('div'); heading.className = 'slash-heading';
    heading.textContent = `${providerName()} 命令`;
    const hint = document.createElement('span'); hint.textContent = '↑↓ 选择 · Enter / Tab 补全'; heading.append(hint); menu.append(heading);
    const list = document.createElement('div'); list.id = 'slash-options'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '快捷命令'); menu.append(list);
    candidates.forEach((command, i) => {
      const row = document.createElement('button'); row.type = 'button'; row.id = `slash-option-${i}`;
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === active));
      const name = document.createElement('b'); name.textContent = command.name;
      const description = document.createElement('span'); description.textContent = command.description;
      row.append(name, description); row.onpointerdown = event => { event.preventDefault(); choose(i); }; list.append(row);
    });
    if (!candidates.length) { const empty = document.createElement('p'); empty.textContent = '没有匹配的命令'; list.append(empty); }
    menu.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true');
    if (candidates.length) input.setAttribute('aria-activedescendant', `slash-option-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }
  function refresh() {
    if (document.activeElement !== input || input.disabled || !/^\/[^\n]*$/.test(input.value) || /\s$/.test(input.value) || input.selectionStart !== input.value.length) return close();
    candidates = searchCommands(commands(), input.value); active = 0; paint();
  }
  input.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  input.addEventListener('compositionstart', close);
  input.addEventListener('compositionend', refresh);
  input.addEventListener('focus', refresh);
  input.addEventListener('click', refresh);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (event.isComposing || menu.classList.contains('hidden') || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
    if (!candidates.length && event.key !== 'Escape') return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' || event.key === 'Tab') choose(active);
    else { active = (active + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length; paint(); }
  }, true);
  return { refresh, close };
}
