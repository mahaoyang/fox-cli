import { $, esc } from '../../ui/dom.js';

// The toolbar's full command list; typing "/" uses the search in slash-commands.js.
export function createCommandMenu({ commands, openModels }) {
  const menu = $('#command-menu'), options = $('#command-options'), input = $('#prompt-input');
  const close = () => menu.classList.add('hidden');
  function renderCommands() {
    options.innerHTML = commands().map(command => {
      const description = esc(command.description || '');
      return `<button class="command-option" data-command="${esc(command.name)}"><b class="command-name">${esc(command.name)}</b><span class="command-description" title="${description}">${description}</span></button>`;
    }).join('');
  }
  options.onclick = event => {
    const command = event.target.closest('.command-option')?.dataset.command;
    if (!command) return;
    close();
    if (command === '/model') { openModels(); return; }
    input.value = command + ' ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  };
  $('#command-toggle').onclick = () => menu.classList.toggle('hidden');
  document.addEventListener('click', event => {
    if (!event.target.closest('#command-menu, #command-toggle')) close();
  });
  return { renderCommands };
}
