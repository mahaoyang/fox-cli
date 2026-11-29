(() => {
  const root = document.documentElement;
  const policy = window.foxTheme;
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  let preference = policy.preference(window.foxDesktop?.themePreference);
  try {
    const saved = localStorage.getItem('fox:ui:tone') ?? localStorage.getItem('fox-tone');
    preference = policy.preference(saved) ?? preference;
    if (preference) localStorage.setItem('fox:ui:tone', preference);
    localStorage.removeItem('fox-tone');
  } catch {}
  let tone;
  function apply() {
    tone = policy.resolve(preference, systemTheme.matches);
    root.dataset.tone = tone;
    const color = getComputedStyle(root).getPropertyValue('--bg').trim();
    if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    window.foxDesktop?.setWindowTone?.(tone, preference);
    const button = document.getElementById('theme-toggle');
    if (!button) return;
    const label = tone === 'dark' ? '切换浅色' : '切换深色';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(tone === 'dark'));
    button.querySelector('use').setAttribute('href', '/icons.svg#' + (tone === 'dark' ? 'sun' : 'moon'));
  }
  systemTheme.addEventListener('change', () => { if (!preference) apply(); });
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme-toggle').onclick = () => {
      preference = tone === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('fox:ui:tone', preference); } catch {}
      apply();
    };
  });
})();

(() => {
  const root = document.documentElement;
  const storageKey = 'fox:ui:font-size';
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'medium' || saved === 'large') root.dataset.fontSize = saved;
  } catch {}

  document.addEventListener('DOMContentLoaded', () => {
    const buttons = document.querySelectorAll('#ui-font-size button');
    function updateSelection(size) {
      for (const button of buttons) {
        button.setAttribute('aria-pressed', String(button.dataset.size === size));
      }
    }
    updateSelection(root.dataset.fontSize || 'small');
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const size = button.dataset.size;
        root.dataset.fontSize = size;
        updateSelection(size);
        try { localStorage.setItem(storageKey, size); } catch {}
      });
    }
  });
})();
