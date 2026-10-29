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
    if (!explicit && (inline || !/^(?:[^<>:*?"|]+[\\/])+[^<>:*?"|]*$|^[^\s<>:*?"|]+\.[a-z\d]+(?::\d+(?::\d+)?)?(?:#L\d+(?:C\d+)?)?$/i.test(text))) return null;
    try { text = decodeURIComponent(text); } catch { return null; }
    text = text.replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, '');
  }
  if (/^(?:\/\/|\\\\)/.test(text) && !/^(?:\/\/|\\\\)wsl(?:\.localhost|\$)[\\/]/i.test(text)) return null;
  text = text.replace(/:\d+(?::\d+)?$/, '');
  return text && !/[\0\r\n]/.test(text) ? text : null;
}

export function bindLocalPaths({ selected, api, toast, root = document }) {
  root.addEventListener('click', async event => {
    const reference = event.target.closest('[data-local-path], .prompt-file[data-path]');
    if (!reference || !reference.closest('.messages, #history-preview-messages')) return;
    event.preventDefault(); event.stopPropagation();
    const item = selected(), context = reference.closest('[data-session-context]');
    const profileId = context?.dataset.profileContext || item?.id, sessionId = context?.dataset.sessionContext || item?.sessionId;
    if (!profileId || !sessionId) return toast('请先选择会话');
    try {
      await api(`/api/instances/${profileId}/open-directory`, 'POST', {
        target: 'path', path: reference.dataset.localPath || reference.dataset.path, sessionId,
      });
    } catch (error) { toast(error.message); }
  });
}
