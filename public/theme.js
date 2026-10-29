(() => {
  const root = document.documentElement;
  let tone = 'dark';
  try {
    const saved = localStorage.getItem('fox:ui:tone') ?? localStorage.getItem('fox-tone');
    if (saved === 'light' || saved === 'dark') tone = saved;
    localStorage.setItem('fox:ui:tone', tone);
    localStorage.removeItem('fox-tone');
  } catch {}
  function apply() {
    root.dataset.tone = tone;
    const color = getComputedStyle(root).getPropertyValue('--bg').trim();
    if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    window.foxDesktop?.setWindowTone?.(tone);
    const button = document.getElementById('theme-toggle');
    if (!button) return;
    const label = tone === 'dark' ? '切换浅色' : '切换深色';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(tone === 'dark'));
    button.querySelector('use').setAttribute('href', '/icons.svg#' + (tone === 'dark' ? 'sun' : 'moon'));
  }
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme-toggle').onclick = () => {
      tone = tone === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('fox:ui:tone', tone); } catch {}
      apply();
    };
  });
})();
