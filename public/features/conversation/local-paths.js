import { createContextMenu } from '../../ui/context-menu.js';
import { baseName } from '../../ui/file-chip.js';
import { absoluteLocalPath } from '../../../shared/policies/local-paths.js';
import { precedingPaths } from '../../../shared/policies/tool-paths.js';

const references = new WeakMap();
const chosen = new Map(); // An ambiguous path is asked about once.
export function bindMessagePaths(node, messages, message, profileId, sessionId) {
  if (message.role === 'assistant' || message.role === 'thought') {
    references.set(node, { messages, message, profileId, sessionId });
  }
}

// Click opens the file itself; the context menu, also on chips in the composer, opens its directory or copies the path.
export function bindLocalPaths({ selected, api, toast, root = document }) {
  const menu = createContextMenu({ id: 'local-path-menu', entries: [['folder', 'folder', '打开目录'], ['copy', 'copy', '复制文本']], onAction: (action, reference) => void (action === 'copy' ? copyText(reference) : openReference(reference, 'directory')) });
  // The plain path as written, never the ⟦…⟧ form drafts store.
  async function copyText({ dataset }) {
    try { await navigator.clipboard.writeText(dataset.copyText || dataset.localPath || dataset.path); }
    catch (error) { toast(error); }
  }
  const referenceOf = (event, roots = '.messages, #history-preview-messages, .flow-panel') => {
    const reference = event.target.closest('[data-local-path], .prompt-file[data-path]');
    return reference?.closest(roots) && !reference.closest('.prompt-queue') ? reference : null;
  };
  root.addEventListener('click', event => {
    const reference = referenceOf(event);
    if (!reference) return;
    event.preventDefault(); event.stopPropagation();
    void openReference(reference, reference.dataset.open || 'file');
  });
  root.addEventListener('contextmenu', event => {
    const reference = referenceOf(event, '.messages, #history-preview-messages, .flow-panel, .prompt-editor');
    if (!reference) return;
    event.preventDefault(); event.stopPropagation();
    menu.open(reference, event);
  });
  // Not on scroll: a streaming reply scrolls by itself.
  root.addEventListener('wheel', menu.close, { capture: true, passive: true });
  async function openReference(reference, open) {
    const item = selected(), context = reference.closest('[data-session-context]');
    const row = references.get(reference.closest('.message, .thought-card'));
    const profileId = row?.profileId || context?.dataset.profileContext || item?.id;
    const sessionId = row?.sessionId || context?.dataset.sessionContext || item?.sessionId;
    const path = reference.dataset.localPath || reference.dataset.path;
    const relative = row && !absoluteLocalPath(path);
    const hints = relative ? precedingPaths(row.messages, row.message) : [], sessionHints = relative ? precedingPaths(row.messages, row.message, { session: true }) : [];
    if (!profileId || !sessionId) return toast('请先选择会话');
    try {
      const request = path => api(`/api/instances/${profileId}/open-directory`, 'POST', { target: 'path', open, path, sessionId, ...(hints.length && { hints }), ...(sessionHints.length && { sessionHints }) });
      const key = JSON.stringify([profileId, sessionId, path, hints]);
      const result = await request(chosen.get(key) || path);
      if (result?.candidates) {
        const choice = await choosePath(result.candidates);
        if (choice) { chosen.set(key, choice); await request(choice); }
      }
    } catch (error) { toast(error); }
  }
}

// Candidates share most of their path, so each row leads with the folders that tell it apart.
function choosePath(paths) {
  return new Promise(resolve => {
    const parts = paths.map(path => path.split(/[\\/]/)), shortest = Math.min(...parts.map(list => list.length));
    let head = 0, tail = 0;
    while (head < shortest - 1 && parts.every(list => list[head] === parts[0][head])) head++;
    while (tail < shortest - head - 1 && parts.every(list => list.at(-1 - tail) === parts[0].at(-1 - tail))) tail++;
    const dialog = document.createElement('dialog');
    dialog.className = 'prompt-history-dialog path-choices';
    dialog.setAttribute('aria-label', '选择打开位置');
    const heading = document.createElement('h3');
    heading.textContent = `选择 ${baseName(paths[0])}`;
    dialog.append(heading);
    paths.forEach((path, index) => {
      const button = document.createElement('button'), name = document.createElement('b'), full = document.createElement('small');
      button.type = 'button';
      name.textContent = parts[index].slice(head, parts[index].length - tail).join(' / ');
      full.textContent = path;
      button.append(name, ' ', full);
      button.onclick = () => dialog.close(path);
      dialog.append(button);
    });
    dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue); };
    document.body.append(dialog);
    dialog.showModal();
  });
}
