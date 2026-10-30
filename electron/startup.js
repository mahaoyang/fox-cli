const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const preference = window.foxDesktop?.themePreference;
function applyTheme() {
  const tone = window.foxTheme.resolve(preference, systemTheme.matches);
  document.documentElement.dataset.tone = tone;
  window.foxDesktop?.setWindowTone?.(tone, preference);
}
applyTheme();
systemTheme.addEventListener('change', applyTheme);
