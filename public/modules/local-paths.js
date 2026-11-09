export function bindLocalPaths({ selected, api, toast, root = document }) {
  root.addEventListener('click', async event => {
    const reference = event.target.closest('[data-local-path], .prompt-file[data-path]');
    if (!reference || !reference.closest('.messages, #history-preview-messages, .flow-panel')) return;
    event.preventDefault(); event.stopPropagation();
    const item = selected(), context = reference.closest('[data-session-context]');
    const profileId = context?.dataset.profileContext || item?.id, sessionId = context?.dataset.sessionContext || item?.sessionId;
    if (!profileId || !sessionId) return toast('请先选择会话');
    try {
      await api(`/api/instances/${profileId}/open-directory`, 'POST', {
        target: 'path', path: reference.dataset.localPath || reference.dataset.path, sessionId,
      });
    } catch (error) { toast(error); }
  });
}
