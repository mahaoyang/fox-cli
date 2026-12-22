import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';
import { $ } from '../../ui/dom.js';

export function createQuietMode({ onChange }) {
  const button = $('#quiet-toggle');
  let quiet = browserPreference('quiet') === 'true';
  function sync() {
    const label = quiet ? '关闭安静模式' : '开启安静模式';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(quiet));
    button.querySelector('use').setAttribute('href', '/icons.svg#' + (quiet ? 'bell-off' : 'bell'));
  }
  button.onclick = () => {
    quiet = !quiet;
    rememberBrowserPreference('quiet', quiet);
    sync(); onChange();
  };
  sync();
  return { enabled: () => quiet };
}
