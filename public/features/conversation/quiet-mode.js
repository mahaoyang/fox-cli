import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';
import { $ } from '../../ui/dom.js';

// One button cycles through how much of the tool/thought work the transcript shows.
// 'true' is what the former two-state switch stored, so it keeps meaning "fold".
const modes = [
  { value: 'false', quiet: false, icon: 'bell', label: '显示全部步骤', next: '折叠步骤' },
  { value: 'true', quiet: 'fold', icon: 'bell-minus', label: '安静模式：折叠步骤', next: '隐藏步骤' },
  { value: 'hide', quiet: 'hide', icon: 'bell-off', label: '安静模式：隐藏步骤', next: '显示全部步骤' },
];

export function createQuietMode({ onChange }) {
  const button = $('#quiet-toggle');
  let index = Math.max(0, modes.findIndex(mode => mode.value === browserPreference('quiet')));
  function sync() {
    const { quiet, icon, label, next } = modes[index];
    const title = `${label}（点击切换为${next}）`;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-pressed', String(Boolean(quiet)));
    button.querySelector('use').setAttribute('href', '/icons.svg#' + icon);
  }
  button.onclick = () => {
    index = (index + 1) % modes.length;
    rememberBrowserPreference('quiet', modes[index].value);
    sync(); onChange();
  };
  sync();
  return { mode: () => modes[index].quiet };
}
