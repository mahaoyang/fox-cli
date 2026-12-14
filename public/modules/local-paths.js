export function bindLocalPaths({ selected, api, toast, root = document }) {
  root.addEventListener('click', async event => {
    const reference = event.target.closest('[data-local-path], .prompt-file[data-path]');
    if (!reference || !reference.closest('.messages, #history-preview-messages, .flow-panel')) return;
    event.preventDefault(); event.stopPropagation();
    const item = selected(), context = reference.closest('[data-session-context]');
    const profileId = context?.dataset.profileContext || item?.id, sessionId = context?.dataset.sessionContext || item?.sessionId;
    if (!profileId || !sessionId) return toast('请先选择会话');
    try {
      const reveal = path => api(`/api/instances/${profileId}/open-directory`, 'POST', { target: 'path', path, sessionId });
      const result = await reveal(reference.dataset.localPath || reference.dataset.path);
      if (result?.candidates) {
        const choice = await chooseProject(result.candidates);
        if (choice) await reveal(choice);
      }
    } catch (error) { toast(error); }
  });
}

function chooseProject(paths) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-history-dialog path-choices';
    dialog.setAttribute('aria-label', '选择视频项目');
    const heading = document.createElement('h3');
    heading.textContent = '多个项目包含此文件，请选择要打开的位置';
    dialog.append(heading);
    for (const path of paths) {
      const button = document.createElement('button');
      button.textContent = path;
      button.onclick = () => dialog.close(path);
      dialog.append(button);
    }
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue); };
    document.body.append(dialog);
    dialog.showModal();
  });
}
