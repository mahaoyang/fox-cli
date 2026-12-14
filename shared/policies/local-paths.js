// Recognize web URLs (including localhost / loopback addresses) so they open in the browser.
export function webUrl(value) {
  const text = String(value || '').trim();
  if (!text || /[\s\0]/.test(text)) return null;
  let candidate = null;
  if (/^https?:\/\//i.test(text)) {
    candidate = text;
  } else if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{1,5}(?:[/?#].*)?|\/.*)$/i.test(text)) {
    candidate = `http://${text}`;
  } else if (/^www\.[a-z\d-]+(?:\.[a-z\d-]+)+(?::\d{1,5})?(?:[/?#].*)?$/i.test(text)) {
    candidate = `https://${text}`;
  }
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// Convert CLI file references to local paths without treating web URLs as files.
export function localPath(value, { inline = false } = {}) {
  let text = String(value || '').trim();
  if (!text || /[\0\r\n]/.test(text)) return null;
  if (webUrl(text)) return null;
  if (/^file:/i.test(text)) {
    try {
      const url = new URL(text);
      if (url.hostname && url.hostname !== 'localhost' && !/^wsl(?:\.localhost|\$)$/i.test(url.hostname)) return null;
      text = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(text)) text = text.slice(1);
      if (/^wsl/i.test(url.hostname)) text = `//${url.hostname}${text}`;
    } catch { return null; }
  } else {
    if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) return null;
    if (/^(?:\/\/|\\\\)/.test(text) && !/^(?:\/\/|\\\\)wsl(?:\.localhost|\$)[\\/]/i.test(text)) return null;
    if (/^[#?]/.test(text)) return null;
    // Inline code must clearly denote a path; ordinary code remains selectable text.
    const explicit = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|\\\\wsl)/i.test(text);
    // Relative inline paths (spaces allowed) need a directory separator and a file extension or trailing slash.
    const relativeInline = inline && /^[^\s<>:*?"|\\/][^<>:*?"|]*[\\/](?:[^<>:*?"|\\/]*\.[a-z\d]+(?::\d+(?::\d+)?)?(?:#L\d+(?:C\d+)?)?|)$/i.test(text);
    if (!explicit && !relativeInline && (inline || !/^(?:[^<>:*?"|]+[\\/])+[^<>:*?"|]*$|^[^\s<>:*?"|]+\.[a-z\d]+(?::\d+(?::\d+)?)?(?:#L\d+(?:C\d+)?)?$/i.test(text))) return null;
    try { text = decodeURIComponent(text); } catch { return null; }
    text = text.replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, '');
  }
  if (/^(?:\/\/|\\\\)/.test(text) && !/^(?:\/\/|\\\\)wsl(?:\.localhost|\$)[\\/]/i.test(text)) return null;
  text = text.replace(/:\d+(?::\d+)?$/, '');
  return text && !/[\0\r\n]/.test(text) ? text : null;
}


export const absoluteLocalPath = source => /^(?:[a-z]:[\\/]|~[\\/]|[\\/])/i.test(source);
