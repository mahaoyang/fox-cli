// Layout/navigation are intentionally local to this browser.
export function browserPreference(name, fallback = null) {
  try {
    const key = `fox:ui:${name}`;
    let value = localStorage.getItem(key);
    if (value === null) {
      value = localStorage.getItem(`fox-${name}`);
      if (value !== null) localStorage.setItem(key, value);
    }
    localStorage.removeItem(`fox-${name}`);
    return value ?? fallback;
  } catch { return fallback; }
}
export function rememberBrowserPreference(name, value) {
  try { localStorage.setItem(`fox:ui:${name}`, String(value)); } catch {}
}
