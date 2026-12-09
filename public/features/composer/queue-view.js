import { renderUserText } from '../../modules/attachment-view.js';
import { initPromptEditor } from '../../modules/prompt-editor.js';
import { bindUserInputFiles, captureUserInput } from '../../modules/user-input.js';
import { $, icon } from '../../modules/ui.js';
import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';
import { bindSortable } from '../../modules/sortable.js';

export function createQueueView({ state, selected, activeQueue, pendingQueue = () => [], cancelPending = () => {}, captureView, persistChatWork, beginEdit, activityFor, ensureSession, imageResizeEnabled }) {
  let queueCollapsed = false;
  try { queueCollapsed = browserPreference('queue-collapsed') === 'true'; } catch {}
  let activeQueueEditor = null, openingEditor = false;
  function bindQueueEditButton(button, entry, row, panel) {
    button.onpointerdown = async event => {
      if (event.button !== 0) return;
      event.preventDefault();
      if (openingEditor || entry.editing || entry.staging || entry.kind === 'compact') return;
      openingEditor = true;
      const isCurrent = captureView();
      let finishEdit;
      try {
        await activeQueueEditor?.finish(true);
        if (!isCurrent() || !button.isConnected || !activeQueue().includes(entry)) return;
        finishEdit = await beginEdit(entry);
        if (!finishEdit) return;
        if (!isCurrent() || !button.isConnected || !activeQueue().includes(entry)) { await finishEdit(); return; }
      } finally {
        openingEditor = false;
      }
      const placeholder = document.createElement('div');
      entry.editing = true;
      row.classList.add('is-editing');
      button.replaceWith(placeholder);
      const editor = initPromptEditor(placeholder);
      editor.classList.add('queue-editor');
      editor.setAttribute('aria-label', '编辑队列，Enter 或离开时保存');
      editor.value = entry.text;
      let finished = false;
      const fitEditor = () => {
        editor.style.height = 'auto';
        const maxHeight = Math.max(72, Math.min(window.innerHeight * .65, $('.chat-body').clientHeight * .7));
        const height = Math.min(editor.scrollHeight, maxHeight);
        editor.style.height = `${height}px`;
        editor.style.overflowY = editor.scrollHeight > maxHeight ? 'auto' : 'hidden';
      };
      bindUserInputFiles({ input: editor, wrap: row, selected, ensureSession, imageResizeEnabled });
      fitEditor();
      let completion;
      const finish = save => {
        if (completion) return completion;
        finished = true;
        const content = captureUserInput(save ? editor.value : '');
        editor.contentEditable = 'false';
        editor.setAttribute('aria-busy', 'true');
        const cancel = row.querySelector('.queue-cancel');
        if (cancel) cancel.disabled = true;
        if (content.status === 'waiting') editor.title = '附件上传中，完成后保存队列编辑';
        completion = Promise.resolve().then(async () => {
          let failure;
          try {
            if (content.status !== 'empty') entry.text = await content.resolve();
          } catch (error) {
            failure = error;
          } finally {
            entry.editing = false;
            row.classList.remove('is-editing');
            if (cancel) cancel.disabled = false;
            if (activeQueueEditor?.editor === editor) activeQueueEditor = null;
            persistChatWork();
            await finishEdit(failure);
            renderQueue();
          }
        });
        return completion;
      };
      activeQueueEditor = { entry, editor, finish };
      editor.addEventListener('keydown', e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
      });
      editor.addEventListener('input', fitEditor);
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
    const panel = $('#prompt-queue');
    const entries = [...activeQueue(), ...pendingQueue()];
    const { queueAttention, queuePauseReason, queueResultAttention } = activityFor(`${selected()?.id}:${selected()?.sessionId || '@new'}`);
    const pauseNotice = entries.length && {
      attachment: '队列首项的附件尚未就绪，请编辑后重新上传',
      user: '队列已暂停',
    }[queuePauseReason];
    const message = queueAttention || pauseNotice || (!state.queueDraining && queueResultAttention) || '';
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
          if (activeQueueEditor?.entry === entry) void activeQueueEditor.finish(false);
          const current = activeQueue(), index = current.findIndex(row => row.id === entry.id);
          if (index === -1) return;
          current.splice(index, 1);
          persistChatWork();
          renderQueue();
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
        if (gripEl) gripEl.style.visibility = entry.staging || activeQueueEditor ? 'hidden' : '';
      }
      if (nextRow !== row) panel.insertBefore(row, nextRow || null);
      nextRow = row.nextElementSibling;
    });
    for (const row of panel.querySelectorAll('.queue-row')) if (!kept.has(row.dataset.queueId)) row.remove();
    if (activeQueueEditor && !activeQueueEditor.editor.isConnected) void activeQueueEditor.finish(true);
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
    const isCurrent = captureView();
    if (openingEditor || activeQueueEditor) { renderQueue(); return; }
    openingEditor = true;
    try {
      const finishEdit = await beginEdit();
      if (!finishEdit) { renderQueue(); return; }
      if (!isCurrent()) { await finishEdit(); return; }
      const entries = activeQueue();
      const next = [...entries].sort((a, b) => (order.get(a.id) ?? entries.length) - (order.get(b.id) ?? entries.length));
      entries.splice(0, entries.length, ...next);
      renderQueue();
      persistChatWork();
      await finishEdit();
    } finally {
      openingEditor = false;
    }
  }, { handle: '.queue-grip', idOf: row => row.dataset.queueId });

  return { renderQueue, getEditor: () => activeQueueEditor, clearEditor: () => { activeQueueEditor = null; } };
}
