// Convert CLI file references to local paths without treating web URLs as files.
export function localPath(value, { inline = false } = {}) {
  let text = String(value || '').trim();
  if (!text || /[\0\r\n]/.test(text)) return null;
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

