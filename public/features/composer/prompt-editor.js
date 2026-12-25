import { copiedText, cutRange, deletionRange, splitsTask } from './prompt-edits.js';
import { userInputStatus } from './user-input.js';
import { createPromptUndo } from './prompt-undo.js';
import { createPromptDocument } from './prompt-document.js';
import { createAnnotationProjection } from './annotation-projection.js';
import { createPromptLayout } from './prompt-layout.js';
import {
  attachmentNode,
  needsPromptRender,
  promptNodes,
  syncBackgroundPresentation,
} from './prompt-content.js';
import { typedPath } from '../../../shared/policies/local-paths.js';
import { readPromptClipboard, writePromptClipboard } from './prompt-clipboard.js';

export function initPromptEditor(old = document.querySelector('#prompt-input')) {
  const input = document.createElement('div');
  input.id = old.id;
  input.className = 'prompt-editor';
  input.contentEditable = 'true';
  input.setAttribute('role', 'textbox');
  input.setAttribute('aria-multiline', 'true');
  input.setAttribute('aria-label', '输入消息');
  input.spellcheck = false;
  old.replaceWith(input);
  const layout = createPromptLayout(input);
  const { value, snapshot, selection, setSelection } = createPromptDocument(input);
  const projection = createAnnotationProjection(input);
  function updatePresentation(text = value()) {
    input.classList.toggle('is-empty', !text && !projection.present);
    input.dataset.inputStatus = userInputStatus(text);
    syncBackgroundPresentation(input, composing);
  }
  let annotationItems = [],
    annotationScope,
    restoreAnnotations,
    retainAnnotations,
    restoring = false;
  input.setAnnotationCards = (nodes, binding) => {
    if (binding) {
      const switched = annotationScope !== binding.scope;
      const sameBlocks = JSON.stringify(annotationItems) === JSON.stringify(binding.ids);
      if (switched) retainAnnotations?.([]);
      annotationScope = binding.scope;
      annotationItems = [...binding.ids];
      retainAnnotations = binding.retain;
      restoreAnnotations = binding.restore;
      if (switched || binding.consumed) history.reset(value(), annotationItems);
      else if (!restoring && !sameBlocks) history.record(value(), selection(), annotationItems);
    }
    projection.replace(nodes);
    updatePresentation();
  };
  function render(text, caret) {
    const nodes = promptNodes(text);
    input.replaceChildren(...nodes, ...projection.nodes);
    updatePresentation(text);
    if (caret) {
      setSelection(...caret);
      layout.revealCaret(text, caret);
    }
  }
  let disabled = false,
    composing = false,
    composingOrigin = null;
  const history = createPromptUndo(ids => retainAnnotations?.(ids));
  // Moving the caret updates the current snapshot without creating an edit.
  function rememberSelection() {
    history.rememberSelection(value(), selection());
  }
  function undo(redo) {
    // Capture pending DOM edits (including the final IME commit) before leaving them.
    history.record(value(), selection(), annotationItems);
    const entry = history.move(redo);
    if (!entry) return;
    restoring = true;
    try {
      restoreAnnotations?.(entry.annotations);
      render(entry.text, entry.caret);
    } finally {
      restoring = false;
    }
    changed(redo ? 'historyRedo' : 'historyUndo');
  }
  Object.defineProperties(input, {
    composing: { get: () => composing },
    value: {
      get: value,
      set: text => {
        text = String(text ?? '');
        if (text === value()) return;
        render(text);
        history.reset(text, annotationItems);
        input.dispatchEvent(new Event('promptchange'));
      },
    },
    selectionStart: { get: () => selection()[0] },
    selectionEnd: { get: () => selection()[1] },
    disabled: {
      get: () => disabled,
      set: v => {
        v = !!v;
        if (v === disabled) return;
        disabled = v;
        input.contentEditable = String(!disabled);
        input.setAttribute('aria-disabled', String(disabled));
      },
    },
  });
  input.settleAttachment = (token, replacement) => {
    history.settleAttachment(token, replacement);
    const matches = [...input.querySelectorAll('.prompt-file')].filter(node => node.dataset.token === token);
    if (!matches.length) return false;
    // Keep the native IME text node and selection alive during composition.
    const chip = attachmentNode(replacement);
    // Replacing the chip collapses a DOM range immediately after it to its left.
    const saved = !composing && document.activeElement === input ? selection() : null;
    const before = saved && value();
    for (const node of matches) node.replaceWith(chip.cloneNode(true));
    if (saved) {
      const adjust = pos => pos + (before.slice(0, pos).split(token).length - 1) * (replacement.length - token.length);
      setSelection(...saved.map(adjust));
    }
    updatePresentation();
    return true;
  };
  input.setSelectionRange = setSelection;
  input.setRangeText = (text, start = selection()[0], end = selection()[1], mode = 'end') => {
    rememberSelection();
    const before = value();
    render(
      before.slice(0, start) + text + before.slice(end),
      mode === 'select' ? [start, start + text.length] : [start + text.length, start + text.length],
    );
  };
  // The icon and placeholder are controls for entering the task. Leave
  // clicks in the editor, drag selection and keyboard navigation native.
  input.addEventListener('click', event => {
    const shell = event.target.closest?.('.bg-task-open, .bg-task-close');
    if (!shell || disabled || composing || event.shiftKey || !window.getSelection().isCollapsed) return;
    const box = shell.getBoundingClientRect();
    const after = shell.classList.contains('bg-task-open')
      ? event.clientX > box.left + 6
      : event.clientX >= box.right - 5;
    window.getSelection().collapse(input, [...input.childNodes].indexOf(shell) + Number(after));
  });
  input.addEventListener('input', e => {
    projection.restore();
    const draft = snapshot();
    if (composing || e.isComposing) return updatePresentation(draft.text);
    // A programmatic draft update must not move selection out of another editor.
    let text = draft.text,
      caret = selection();
    if (e.inputType === 'insertText' && e.data === ' ' && !projection.present && caret[0] === caret[1]) {
      const found = typedPath(text.slice(0, caret[0] - 1));
      if (found) {
        // The typed text stays one undo step away.
        history.record(text, caret, annotationItems);
        const start = caret[0] - 1 - found.path.length;
        text = text.slice(0, start) + found.token + text.slice(caret[0] - 1);
        caret = [start + found.token.length + 1, start + found.token.length + 1];
      }
    }
    if (!projection.present && (text !== draft.text || needsPromptRender(input, draft))) {
      render(text, document.activeElement === input ? caret : null);
    } else {
      updatePresentation(text);
    }
    history.record(text, caret, annotationItems);
  });
  input.addEventListener('compositionstart', () => {
    composing = true;
    composingOrigin = { text: value(), caret: selection() };
    history.rememberSelection(composingOrigin.text, composingOrigin.caret);
    input.classList.remove('is-empty');
    syncBackgroundPresentation(input, composing);
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    const origin = composingOrigin;
    composingOrigin = null;
    const draft = snapshot();
    const { text } = draft;
    const caret = selection();
    const sel = window.getSelection();
    const anchorEl = sel?.anchorNode?.nodeType === 1 ? sel.anchorNode : sel?.anchorNode?.parentElement;
    const stuckInShell = Boolean(anchorEl?.closest?.('[contenteditable="false"]'));
    if (!projection.present && needsPromptRender(input, draft)) {
      render(text, document.activeElement === input ? caret : null);
    } else {
      updatePresentation(text);
      if (document.activeElement === input) {
        if (origin && text === origin.text) setSelection(...origin.caret);
        else if (stuckInShell) setSelection(...caret);
      }
    }
    history.record(text, selection(), annotationItems);
  });
  function changed(type) {
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type || 'insertText' }));
  }
  input.addEventListener('beforeinput', e => {
    if (composing || e.isComposing) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      undo(e.inputType === 'historyRedo');
      return;
    }
    if (projection.deleteSelection(e)) {
      changed();
      return;
    }
    const text = value();
    let [start, end] = selection();
    history.rememberSelection(text, [start, end]);
    if (splitsTask(text, start, end)) {
      e.preventDefault();
      return;
    }
    if (e.inputType.startsWith('delete')) {
      const range = deletionRange(text, start, end, e.inputType);
      if (!range) return e.preventDefault();
      [start, end] = range;
      if (start !== end) {
        e.preventDefault();
        input.setRangeText('', start, end);
        changed(e.inputType);
      }
    } else if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      input.setRangeText('\n', start, end);
      changed();
    }
  });
  input.addEventListener('paste', e => {
    if (e.clipboardData.files.length) return;
    e.preventDefault();
    const [start, end] = selection();
    if (splitsTask(value(), start, end)) return;
    input.setRangeText(readPromptClipboard(e.clipboardData), start, end);
    changed('insertFromPaste');
  });
  // Leave candidate navigation and confirmation to the IME, including legacy Process keys.
  input.addEventListener(
    'keydown',
    e => {
      if (composing || e.isComposing || e.keyCode === 229) return e.stopImmediatePropagation();
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        undo(e.key.toLowerCase() === 'y' || e.shiftKey);
      }
    },
    true,
  );
  input.addEventListener('copy', e => {
    const [a, b] = selection();
    if (a !== b) {
      e.preventDefault();
      writePromptClipboard(e.clipboardData, copiedText(value(), a, b));
    }
  });
  input.addEventListener('cut', e => {
    let [start, end] = selection();
    if (start === end) return;
    e.preventDefault();
    const text = value();
    [start, end] = cutRange(text, start, end);
    if (start >= end || splitsTask(text, start, end)) return;
    writePromptClipboard(e.clipboardData, text.slice(start, end));
    input.setRangeText('', start, end);
    changed('deleteByCut');
  });
  render(old.value || '');
  history.reset(old.value || '');
  return input;
}
