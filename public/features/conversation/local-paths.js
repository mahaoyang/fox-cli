import { absoluteLocalPath } from '../../../shared/policies/local-paths.js';
import { precedingPaths } from '../../../shared/policies/tool-paths.js';

const references = new WeakMap();
export function bindMessagePaths(node, messages, message, profileId, sessionId) {
  if (message.role === 'assistant' || message.role === 'thought') {
    references.set(node, { messages, message, profileId, sessionId });
  }
}

export function bindLocalPaths({ selected, api, toast, root = document }) {
  root.addEventListener('click', async event => {
    const reference = event.target.closest('[data-local-path], .prompt-file[data-path]');
    if (!reference || !reference.closest('.messages, #history-preview-messages, .flow-panel') || reference.closest('.prompt-queue')) return;
    event.preventDefault(); event.stopPropagation();
    const item = selected(), context = reference.closest('[data-session-context]');
    const row = references.get(reference.closest('.message, .thought-card'));
    const profileId = row?.profileId || context?.dataset.profileContext || item?.id;
    const sessionId = row?.sessionId || context?.dataset.sessionContext || item?.sessionId;
    const path = reference.dataset.localPath || reference.dataset.path;
    const hints = row && !absoluteLocalPath(path) ? precedingPaths(row.messages, row.message) : [];
    if (!profileId || !sessionId) return toast('请先选择会话');
    try {
      const reveal = path => api(`/api/instances/${profileId}/open-directory`, 'POST', { target: 'path', path, sessionId, ...(hints.length && { hints }) });
      const result = await reveal(path);
      if (result?.candidates) {
        const choice = await choosePath(result.candidates);
        if (choice) await reveal(choice);
      }
    } catch (error) { toast(error); }
  });
}

function choosePath(paths) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-history-dialog path-choices';
    dialog.setAttribute('aria-label', '选择打开位置');
    const heading = document.createElement('h3');
    heading.textContent = '找到多个匹配路径，请选择要打开的位置';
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
