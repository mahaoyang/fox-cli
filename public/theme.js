(() => {
  const root = document.documentElement;
  const policy = window.foxTheme;
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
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
  let transition;
  function changeTone() {
    if (document.hidden || reducedMotion.matches || !document.startViewTransition) {
      transition?.skipTransition();
      apply();
      return;
    }
    if (transition) return;
    transition = document.startViewTransition(apply);
    void transition.finished.catch(() => {}).then(() => {
      transition = null;
      if (tone !== policy.resolve(preference, systemTheme.matches)) changeTone();
    });
  }
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches && transition) changeTone();
  });
  systemTheme.addEventListener('change', () => { if (!preference) changeTone(); });
  apply();
  function applyAppearance(next, persist = false) {
    const supported = Boolean(window.foxDesktop?.appearance?.supported);
    const material = supported ? policy.material(next?.material) : 'none';
    const opacity = policy.opacity(next?.opacity);
    if (material !== 'none') root.dataset.glass = 'on';
    else delete root.dataset.glass;
    root.style.setProperty('--desktop-bg-opacity', `${opacity}%`);
    if (persist && supported) window.foxDesktop?.setAppearance?.({ material, opacity });
    return { supported, material, opacity };
  }
  if (window.foxDesktop?.appearance) applyAppearance(window.foxDesktop.appearance, false);
  window.foxApplyAppearance = value => applyAppearance(value, true);
  const storageKey = 'fox:ui:font-size';
  const sizes = ['small', 'medium', 'large'];
  const labels = { small: '小', medium: '中', large: '大' };
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'medium' || saved === 'large') root.dataset.fontSize = saved;
  } catch {}
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    const themeToggle = document.getElementById('theme-toggle');
    if (themeToggle) themeToggle.onclick = () => {
      preference = policy.resolve(preference, systemTheme.matches) === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('fox:ui:tone', preference); } catch {}
      changeTone();
    };
    const button = document.getElementById('ui-font-size');
    if (!button) return;
    function render(size) {
      button.dataset.size = size;
      button.title = `字号：${labels[size]}（点击切换）`;
      button.setAttribute('aria-label', `字号：${labels[size]}，点击切换`);
    }
    render(root.dataset.fontSize || 'small');
    button.addEventListener('click', () => {
      const size = sizes[(sizes.indexOf(root.dataset.fontSize || 'small') + 1) % sizes.length];
      if (size === 'small') delete root.dataset.fontSize; else root.dataset.fontSize = size;
      render(size);
      try { localStorage.setItem(storageKey, size); } catch {}
    });
  });
})();
