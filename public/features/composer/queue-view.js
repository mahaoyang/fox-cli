import { renderUserText } from '../../modules/attachment-view.js';
import { initPromptEditor } from '../../modules/prompt-editor.js';
import { initEditorFiles } from '../../modules/editor-files.js';
import { hasPendingAttachments, resolvePendingAttachments, stripPendingTokens } from '../../modules/pending-attachments.js';
import { $, icon, toast } from '../../modules/ui.js';
import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';
import { bindSortable } from '../../modules/sortable.js';

export function createQueueView({ state, selected, activeQueue, pendingQueue = () => [], cancelPending = () => {}, saveDraft, persistChatWork, beginEdit, activityFor, ensureSession, imageResizeEnabled }) {
  let queueCollapsed = false;
  try { queueCollapsed = browserPreference('queue-collapsed') === 'true'; } catch {}
  let activeQueueEditor = null;
  function bindQueueEditButton(button, entry, row, panel) {
    button.onpointerdown = async event => {
      if (event.button !== 0) return;
      event.preventDefault();
      if (entry.editing || entry.kind === 'compact') return;
      if (activeQueueEditor) activeQueueEditor.finish(true);
      const finishEdit = await beginEdit(entry);
      if (!finishEdit) return;
      if (!button.isConnected || !activeQueue().some(current => current.id === entry.id)) { finishEdit(); return; }
      const placeholder = document.createElement('div');
      entry.editing = true;
      row.classList.add('is-editing');
      button.replaceWith(placeholder);
      const editor = initPromptEditor(placeholder);
      editor.classList.add('queue-editor');
      editor.setAttribute('aria-label', '编辑队列，Tab、Enter 或 Esc 保存');
      editor.value = entry.text;
      let finished = false;
      const fitEditor = () => {
        editor.style.height = 'auto';
        const maxHeight = Math.max(72, Math.min(window.innerHeight * .65, $('.chat-body').clientHeight * .7));
        const height = Math.min(editor.scrollHeight, maxHeight);
        editor.style.height = `${height}px`;
        editor.style.overflowY = editor.scrollHeight > maxHeight ? 'auto' : 'hidden';
      };
      initEditorFiles({
        input: editor, wrap: row, selected, ensureSession, imageResizeEnabled,
        insertAttachment(target, token) {
          if (finished || !editor.isConnected) return;
          const start = editor.value === target.before ? target.start : editor.selectionStart;
          const stop = editor.value === target.before ? target.stop : editor.selectionEnd;
          editor.setRangeText(token, start, stop, 'end');
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          editor.focus({ preventScroll: true });
        },
      });
      fitEditor();
      const finish = async (save) => {
        if (finished) return;
        finished = true;
        const rawText = save ? editor.value.trim() : '';
        entry.editing = false;
        row.classList.remove('is-editing');
        if (activeQueueEditor?.editor === editor) activeQueueEditor = null;
        if (rawText) {
          if (hasPendingAttachments(rawText)) {
            entry.text = rawText;
            renderQueue();
            try {
              entry.text = await resolvePendingAttachments(rawText);
            } catch (error) {
              entry.text = stripPendingTokens(rawText) || entry.text;
              toast(error);
            }
            persistChatWork();
          } else {
            entry.text = rawText;
          }
        }
        renderQueue();
        finishEdit();
      };
      activeQueueEditor = { entry, editor, finish };
      editor.addEventListener('keydown', e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); finish(true); }
      });
      editor.addEventListener('input', () => { fitEditor(); persistChatWork(); });
      // Allow a click on another queue item or its cancel button to run first.
      editor.addEventListener('blur', () => setTimeout(() => {
        if (editor.isConnected && document.activeElement !== editor) finish(true);
      }, 0));
      requestAnimationFrame(() => {
        if (!editor.isConnected || finished) return;
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(editor.value.length, editor.value.length);
        fitEditor();
        const rowRect = row.getBoundingClientRect(), panelRect = panel.getBoundingClientRect();
        if (rowRect.bottom > panelRect.bottom) panel.scrollTop += rowRect.bottom - panelRect.bottom;
        else if (rowRect.top < panelRect.top) panel.scrollTop -= panelRect.top - rowRect.top;
      });
    };
  }
  function renderQueue() {
    saveDraft();
    const panel = $('#prompt-queue');
    const entries = [...activeQueue(), ...pendingQueue()];
    const { queueAttention, queuePauseReason } = activityFor(`${selected()?.id}:${selected()?.sessionId || '@new'}`);
    const message = queueAttention || (entries.length && queuePauseReason === 'user' ? '队列已暂停' : '');
    const notice = $('#queue-attention');
    notice.textContent = message; notice.classList.toggle('hidden', !message);
    panel.classList.toggle('hidden', !entries.length && !message);
    panel.classList.toggle('is-collapsed', queueCollapsed);
    panel.classList.toggle('is-single', entries.length < 2);
    const collapse = $('#queue-collapse');
    collapse.setAttribute('aria-expanded', String(!queueCollapsed));
    collapse.title = queueCollapsed ? '展开队列' : '折叠队列';
    collapse.querySelector('span').textContent = `任务队列 ${entries.length}`;
    collapse.querySelector('use').setAttribute('href', queueCollapsed ? '/icons.svg#chevron-right' : '/icons.svg#chevron-down');
    const resume = $('#queue-resume');
    const running = state.queueMayContinue !== false;
    resume.classList.remove('hidden');
    resume.innerHTML = icon(running ? 'square' : 'play');
    resume.title = running ? '停止队列（当前回复继续）' : '运行队列';
    resume.setAttribute('aria-label', resume.title);
    resume.setAttribute('aria-pressed', String(running));
    const existing = new Map([...panel.querySelectorAll('.queue-row')].map(row => [row.dataset.queueId, row]));
    const kept = new Set();
    let added = false;
    let nextRow = panel.querySelector('.queue-heading').nextElementSibling;
    entries.forEach(entry => {
      let row = existing.get(entry.id);
      if (!row) {
        added = true;
        row = document.createElement('div'); row.className = 'queue-row'; row.dataset.queueId = entry.id;
        const edit = document.createElement('button'); edit.className = 'queue-edit';
        const cancel = document.createElement('button'); cancel.className = 'queue-cancel'; cancel.setAttribute('aria-label', '取消此条队列'); cancel.innerHTML = icon('x');
        const grip = document.createElement('span'); grip.className = 'queue-grip'; grip.title = '拖动排序'; grip.setAttribute('aria-hidden', 'true');
        grip.innerHTML = '<svg viewBox="0 0 12 16"><circle cx="4" cy="3" r="1"/><circle cx="8" cy="3" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="4" cy="13" r="1"/><circle cx="8" cy="13" r="1"/></svg>';
        row.append(grip, edit, cancel);
        cancel.onclick = () => {
          if (entry.staging) { cancelPending(entry); return; }
          if (activeQueueEditor?.entry === entry) activeQueueEditor.finish(false);
          const current = activeQueue(), i = current.findIndex(row => row.id === entry.id); if (i !== -1) current.splice(i, 1); renderQueue();
        };
        bindQueueEditButton(edit, entry, row, panel);
      }
      row.classList.toggle('is-next', entry.id === entries[0]?.id && !entry.editing);
      kept.add(entry.id);
      if (!entry.editing && row.querySelector('.queue-editor')) {
        const button = document.createElement('button'); button.className = 'queue-edit';
        bindQueueEditButton(button, entry, row, panel);
        row.querySelector('.queue-editor').replaceWith(button);
      }
      if (!row.querySelector('.queue-editor')) {
        const button = row.querySelector('.queue-edit');
        if (button.dataset.sourceText !== entry.text) {
          button.innerHTML = renderUserText(entry.text);
          button.dataset.sourceText = entry.text;
        }
        button.title = entry.staging ? '附件上传中，完成后按序自动入队' : entry.text;
        button.disabled = entry.kind === 'compact' || !!entry.staging;
        const gripEl = row.querySelector('.queue-grip');
        if (gripEl) gripEl.style.visibility = entry.staging ? 'hidden' : '';
      }
      if (nextRow !== row) panel.insertBefore(row, nextRow || null);
      nextRow = row.nextElementSibling;
    });
    for (const row of panel.querySelectorAll('.queue-row')) if (!kept.has(row.dataset.queueId)) row.remove();
    if (added && !entries.some(entry => entry.editing)) {
      panel.scrollTop = panel.scrollHeight;
    }
  }
  $('#queue-collapse').onclick = () => {
    queueCollapsed = !queueCollapsed;
    try { rememberBrowserPreference('queue-collapsed', String(queueCollapsed)); } catch {}
    renderQueue();
  };

  // Drag a row by its grip to reorder. The server queue is paused around the change, like a text edit.
  bindSortable('#prompt-queue', '.queue-row', async ids => {
    const order = new Map(ids.map((id, index) => [id, index]));
    const finishEdit = await beginEdit();
    const entries = activeQueue(); // read after the pause: the server snapshot may have replaced the list
    const next = [...entries].sort((a, b) => (order.get(a.id) ?? entries.length) - (order.get(b.id) ?? entries.length));
    entries.splice(0, entries.length, ...next);
    renderQueue();
    persistChatWork();
    finishEdit?.();
  }, { handle: '.queue-grip', idOf: row => row.dataset.queueId });

  return { renderQueue, getEditor: () => activeQueueEditor, clearEditor: () => { activeQueueEditor = null; } };
}
