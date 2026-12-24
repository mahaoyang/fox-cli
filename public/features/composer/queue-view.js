import { canJoinPrompt } from '../../../shared/policies/queue.js';
import { renderUserText } from './attachment-view.js';
import { initPromptEditor } from './prompt-editor.js';
import { bindUserInputFiles, captureUserInput } from './user-input.js';
import { $, icon } from '../../ui/dom.js';
import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';
import { bindSortable } from '../../ui/sortable.js';

export function createQueueView({ state, selected, activeQueue, shownQueue = activeQueue, pendingQueue = () => [], transcript, cancelPending = () => {}, captureView, persistChatWork, beginEdit, activityFor, ensureSession }) {
  let queueCollapsed = false, arrivingTimer, lastKey;
  try { queueCollapsed = browserPreference('queue-collapsed') === 'true'; } catch {}
  let activeQueueEditor = null, openingEditor = false;
  function bindQueueEditButton(button, row) {
    // A press starts a drag, so editing takes a double click; from the keyboard Enter or Space opens it directly.
    button.onclick = event => { if (event.detail === 0) void edit(); };
    button.ondblclick = event => { event.preventDefault(); void edit(); };
    async function edit() {
      // A rejected steer can restore the same ID with a new entry object.
      const entry = activeQueue().find(entry => entry.id === row.dataset.queueId);
      if (!entry || openingEditor || entry.editing || entry.kind === 'compact') return;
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
      const owner = `${selected().id}:${selected().sessionId}`;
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
      bindUserInputFiles({ input: editor, wrap: row, selected, ensureSession });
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
            persistChatWork(owner);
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
        row.scrollIntoView({ block: 'nearest' });
      });
    }
  }
  function renderQueue() {
    const panel = $('#prompt-queue');
    const entries = [...shownQueue(), ...pendingQueue()];
    const existing = new Map([...panel.querySelectorAll('.queue-row')].map(row => [row.dataset.queueId, row]));
    const shown = [...existing.keys()];
    const item = selected(), key = `${item?.id}:${item?.sessionId || '@new'}`;
    const { queueAttention, queuePauseReason, queueResultAttention } = activityFor(key);
    const pauseNotice = entries.length && {
      preflight: '队列已暂停，请检查连接和模型设置后继续',
      attachment: '队列首项的附件尚未就绪，请编辑后重新上传',
    }[queuePauseReason];
    const message = queueAttention || pauseNotice || (!state.queueDraining && queueResultAttention) || '';
    // Give an ordinary prompt a short chance to enter the live turn. Paused queues,
    // commands, uploads and restored sessions need their controls immediately.
    const eligible = entries.length && state.busy && !state.compacting && state.queueMayContinue !== false
      && !message && !queueCollapsed && !entries[0].staging && canJoinPrompt(entries[0]);
    if (!eligible || lastKey !== key) {
      clearTimeout(arrivingTimer);
      arrivingTimer = undefined;
    } else if (!shown.length) {
      arrivingTimer = setTimeout(() => { arrivingTimer = undefined; renderQueue(); }, 300);
    }
    lastKey = key;
    const arriving = arrivingTimer !== undefined;
    const moved = panel.classList.contains('is-arriving') !== arriving;
    if (moved || shown.length !== entries.length || shown.some((id, i) => id !== entries[i].id)) transcript?.beforeChange();
    const notice = $('#queue-attention');
    notice.textContent = message; notice.classList.toggle('hidden', !message);
    panel.classList.toggle('hidden', !entries.length && !message);
    panel.classList.toggle('is-collapsed', queueCollapsed);
    if (moved) {
      panel.classList.toggle('is-arriving', arriving);
      transcript?.placeLiveRow();
    }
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

    let nextRow = panel.querySelector('.queue-heading').nextElementSibling;
    entries.forEach(entry => {
      let row = existing.get(entry.id);
      if (!row) {
        row = document.createElement('div'); row.className = 'queue-row'; row.dataset.queueId = entry.id;
        const edit = document.createElement('button'); edit.className = 'queue-edit';
        const cancel = document.createElement('button'); cancel.className = 'queue-cancel'; cancel.setAttribute('aria-label', '取消此条队列'); cancel.innerHTML = icon('x');
        const marker = document.createElement('span'); marker.className = 'user-marker'; marker.setAttribute('aria-hidden', 'true'); marker.innerHTML = icon('chevron-right');
        row.append(marker, edit, cancel);
        cancel.onclick = () => {
          const id = row.dataset.queueId;
          const pending = pendingQueue().find(entry => entry.id === id);
          if (pending) { cancelPending(pending); return; }
          const current = activeQueue(), index = current.findIndex(entry => entry.id === id);
          if (index === -1) return;
          if (activeQueueEditor?.entry === current[index]) void activeQueueEditor.finish(false);
          current.splice(index, 1);
          persistChatWork();
          renderQueue();
        };
        bindQueueEditButton(edit, row);
      }
      row.classList.toggle('is-staging', !!entry.staging || !!entry.delivering);
      row.querySelector('.queue-cancel').disabled = !!entry.delivering;
      row.classList.toggle('is-next', entry.id === entries[0]?.id && !entry.editing);
      existing.delete(entry.id);
      if (!entry.editing && row.querySelector('.queue-editor')) {
        const button = document.createElement('button'); button.className = 'queue-edit';
        bindQueueEditButton(button, row);
        row.querySelector('.queue-editor').replaceWith(button);
      }
      if (!row.querySelector('.queue-editor')) {
        const button = row.querySelector('.queue-edit');
        if (button.dataset.sourceText !== entry.text) {
          button.innerHTML = `<span class="queue-text">${renderUserText(entry.text)}</span>`;
          button.dataset.sourceText = entry.text;
        }
        button.title = entry.delivering ? '正在送达' : entry.staging ? '附件上传中，完成后按序自动入队' : entry.kind === 'compact' ? entry.text : `双击编辑，拖动排序\n${entry.text}`;
        button.disabled = entry.kind === 'compact' || !!entry.staging || !!entry.delivering;
        row.title = button.disabled ? button.title : '';
      }
      if (nextRow !== row) panel.insertBefore(row, nextRow || null);
      nextRow = row.nextElementSibling;
    });
    for (const row of existing.values()) row.remove();
    if (activeQueueEditor && !activeQueueEditor.editor.isConnected) void activeQueueEditor.finish(true);
  }
  $('#queue-collapse').onclick = () => {
    queueCollapsed = !queueCollapsed;
    try { rememberBrowserPreference('queue-collapsed', String(queueCollapsed)); } catch {}
    renderQueue();
  };

  // Drag a row anywhere to reorder; uploads in progress and the open editor stay put. The server queue is paused around the change, like a text edit.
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
  }, { filter: '.queue-editor, .is-staging', idOf: row => row.dataset.queueId });

  return { renderQueue, getEditor: () => activeQueueEditor, clearEditor: () => { activeQueueEditor = null; } };
}
