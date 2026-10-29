import { profileRow } from '../modules/navigation-view.js';
import { renderAttachment } from '../modules/attachment-view.js';
import { initSelects } from '../modules/select.js';
import { initTooltips } from '../modules/hover-cards.js';
const roles = ['bg', 'panel', 'panel2', 'text', 'muted', 'green', 'surface-selected', 'attachment-link', 'success-text', 'warning-text', 'danger-text', 'user-accent'];
for (const role of roles) {
  const item = document.createElement('div'); item.className = 'showcase-swatch';
  item.style.setProperty('--swatch-color', `var(--${role})`);
  const swatch = document.createElement('i'), label = document.createElement('span'); label.textContent = `--${role}`;
  item.append(swatch, label); document.querySelector('#color-roles').append(item);
}
document.querySelector('#showcase-navigation').innerHTML = [
  { id: 'kiro', name: 'Kiro', provider: 'kiro', status: 'running' },
  { id: 'codex', name: 'Codex', provider: 'codex', status: 'idle' },
].map((profile, index) => profileRow(profile, index === 0)).join('');
document.querySelector('#showcase-attachment').innerHTML = `${renderAttachment('⟦路径:/workspace/readme.md⟧')} 附件与正文共享基线。`;
for (const size of [10, 11, 12, 13, 14, 16, 20, 25]) {
  const text = document.createElement('span'); text.style.fontSize = `var(--font-size-${size})`; text.textContent = `${size}px`;
  document.querySelector('#size-scale').append(text);
}
initSelects(); initTooltips();
