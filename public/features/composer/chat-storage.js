import { $ } from '../../ui/dom.js';

// Native session keys route edits to the server, which shares linked composer drafts.
export function createChatStorage({ selected, getQueueEditor, clearQueueEditor, resources, annotations, draftGroupFor = () => undefined }) {
  const drafts = new Map();
  const promptQueues = new Map();
  const snapshots = new Map();
  const snapshot = (draft, queue) => ({ draft: draft || '', queue: JSON.stringify(queue || []) });
  function hydrate() {
    const changed = new Set();
    for (const [key, value] of resources.records) {
      const next = snapshot(value.draft, value.queue);
      const old = snapshots.get(key);
      if (old?.draft === next.draft && old.queue === next.queue) continue;
      if (value.draft) drafts.set(key, value.draft); else drafts.delete(key);
      const existing = new Map((promptQueues.get(key) || []).map(entry => [entry.id, entry]));
      promptQueues.set(key, (value.queue || []).map(entry => { const previous = existing.get(entry.id); if (!previous) return { ...entry, editing: false }; if (!previous.editing) Object.assign(previous, entry); return previous; }));
      snapshots.set(key, next);
      changed.add(key);
    }
    return changed;
  }
  let draftKey = null;
  function currentDraftKey() { const item = selected(); return item ? `${item.id}:${item.sessionId || '@new'}` : null; }
  function visibleDraftKey(key) {
    if (!draftKey || draftKey === key) return key;
    const group = draftGroupFor(key);
    return group && group === draftGroupFor(draftKey) ? draftKey : key;
  }
  function persistChatWork(key = draftKey, draftOnly = false) {
    if (!key || (!snapshots.has(key) && !drafts.has(key) && !promptQueues.has(key))) return;
    const old = snapshots.get(key) || { draft: '', queue: '[]' };
    const draft = drafts.get(key) || '';
    const patch = {};
    if (old.draft !== draft) patch.draft = draft;
    let queue = old.queue;
    if (!draftOnly) {
      const entries = (promptQueues.get(key) || []).map(({ editing, ...entry }) => entry);
      queue = JSON.stringify(entries);
      if (old.queue !== queue) patch.queue = entries;
    }
    if (Object.keys(patch).length) resources.set(key, patch);
    snapshots.set(key, { draft, queue });
  }
  function saveDraft() {
    if ($('#prompt-input').composing) return;
    if (draftKey) {
      const input = $('#prompt-input');
      const value = annotations ? annotations.migrate(draftKey, input.value) : input.value;
      if (value !== input.value) input.value = value;
      if (value) drafts.set(draftKey, value); else drafts.delete(draftKey);
    }
    persistChatWork(draftKey, true);
    document.dispatchEvent(new CustomEvent('composer-draft-change', { detail: { key: draftKey, value: $('#prompt-input').value } }));
  }
  function consumeDraft(key, body) {
    key = visibleDraftKey(key);
    const input = $('#prompt-input');
    const visible = draftKey === key;
    const current = visible ? input.value : drafts.get(key) || '';
    if (current !== body) return;
    drafts.delete(key);
    if (visible) input.value = '';
    persistChatWork(key, true);
  }
  function restoreDraft(key, body, keepBoth = false) {
    if (!resources.records.has(key)) return;
    key = visibleDraftKey(key);
    const input = $('#prompt-input');
    const visible = draftKey === key;
    const existing = visible ? input.value : drafts.get(key) || '';
    if (!resources.records.has(key) || (existing && !keepBoth)) return;
    if (existing && existing !== body) body = [body, existing].filter(Boolean).join('\n\n');
    if (body) drafts.set(key, body);
    if (visible) input.value = body;
    persistChatWork(key, true);
  }
  // Async attachment results belong to their captured draft, even after navigation.
  function insertAttachment({ profileId, sessionId, before, start, stop }, text) {
    const captured = `${profileId}:${sessionId}`;
    if (!resources.records.has(captured)) return;
    const key = visibleDraftKey(captured);
    const visible = currentDraftKey() === key && draftKey === key;
    const input = $('#prompt-input');
    if (visible && input.composing) {
      input.addEventListener('compositionend', () => insertAttachment({ profileId, sessionId, before, start, stop }, text), { once: true });
      return;
    }
    const value = visible ? input.value : drafts.get(key) || '';
    // Editing, sending, or another upload invalidates the old selection.
    const next = value === before ? value.slice(0, start) + text + value.slice(stop)
      : value + (value && !/\s$/.test(value) ? ' ' : '') + text;
    drafts.set(key, next);
    if (visible) {
      if (input.setRangeText) {
        const unchanged = value === before;
        input.setRangeText(unchanged ? text : next.slice(value.length), unchanged ? start : value.length, unchanged ? stop : value.length, 'end');
      } else input.value = next;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else persistChatWork(key, true);
  }
  function replaceAttachment(placeholder, replacement) {
    if (!placeholder) return false;
    let replaced = false;
    const input = $('#prompt-input');
    const current = input?.value || '';
    const idx = current.indexOf(placeholder);
    const settled = input?.settleAttachment?.(placeholder, replacement);
    if (!settled && idx >= 0 && input.composing) {
      // Resolve the placeholder again after commit, even if the user changed drafts.
      input.addEventListener('compositionend', () => replaceAttachment(placeholder, replacement), { once: true });
      return true;
    }
    if (settled) {
      // During IME only persist the token substitution in the last committed draft.
      if (!input.composing) {
        input.dispatchEvent(new Event('input', { bubbles: true }));
        replaced = true;
      }
    } else if (idx >= 0) {
      const focused = document.activeElement === input;
      const selStart = input.selectionStart, selEnd = input.selectionEnd;
      const delta = replacement.length - placeholder.length;
      const adjust = pos => pos <= idx ? pos : pos >= idx + placeholder.length ? pos + delta : idx + replacement.length;
      if (input.setRangeText) {
        input.setRangeText(replacement, idx, idx + placeholder.length, 'end');
        if (focused && input.setSelectionRange) input.setSelectionRange(adjust(selStart), adjust(selEnd));
      } else {
        input.value = current.slice(0, idx) + replacement + current.slice(idx + placeholder.length);
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      replaced = true;
    }
    const seenGroups = new Set();
    const activeGroup = draftKey && draftGroupFor(draftKey);
    if (replaced && activeGroup) seenGroups.add(activeGroup);
    for (const [key, value] of drafts.entries()) {
      const group = draftGroupFor(key);
      if (group && seenGroups.has(group)) continue;
      if (typeof value === 'string' && value.includes(placeholder)) {
        if (group) seenGroups.add(group);
        const next = value.replaceAll(placeholder, () => replacement);
        if (next) drafts.set(key, next);
        else drafts.delete(key);
        persistChatWork(key, true);
        replaced = true;
      }
    }
    return replaced || !!settled;
  }
  function syncDraft() {
    const key = currentDraftKey();
    const input = $('#prompt-input');
    const previous = drafts.get(draftKey) || '';
    const hasUncapturedInput = Boolean(draftKey && input.value !== previous);
    if (key !== draftKey && hasUncapturedInput) saveDraft();
    const changed = hydrate();
    if (key === draftKey) {
      if (changed.has(key)) {
        const raw = drafts.get(key) || '';
        const next = annotations ? annotations.migrate(key, raw) : raw;
        if (next !== raw) drafts.set(key, next);
        // Streaming metadata must not replace an actively edited draft (including IME text).
        if (input.value !== next) {
          if (document.activeElement === input && hasUncapturedInput) saveDraft();
          else input.value = next;
        }
      }
      return;
    }
    draftKey = key;
    const raw = drafts.get(key) || '';
    const next = annotations ? annotations.migrate(key, raw) : raw;
    if (next !== raw) drafts.set(key, next);
    if (input.value !== next) input.value = next;
  }
  function clearChatWork(profileId, sessionId) {
    const matches = key => sessionId ? key === `${profileId}:${sessionId}` : key.startsWith(`${profileId}:`);
    for (const key of drafts.keys()) if (matches(key)) drafts.delete(key);
    for (const [key, entries] of promptQueues) if (matches(key)) {
      if (getQueueEditor() && entries.includes(getQueueEditor().entry)) clearQueueEditor();
      promptQueues.delete(key);
    }
    if (draftKey && matches(draftKey)) { draftKey = null; $('#prompt-input').value = ''; saveDraft(); }
    for (const key of snapshots.keys()) if (matches(key)) snapshots.delete(key);
    resources.remove(profileId, sessionId);
  }
  window.addEventListener('pagehide', () => { saveDraft(); void resources.flush(); });

  function migrateNewDraft(item, sessionId) {
    if (draftKey === `${item.id}:@new`) {
      saveDraft();
      const value = drafts.get(draftKey);
      drafts.delete(draftKey);
      draftKey = `${item.id}:${sessionId}`;
      if (value) drafts.set(draftKey, value);
      if (annotations) { annotations.set(draftKey, annotations.get(`${item.id}:@new`)); annotations.set(`${item.id}:@new`, []); }
      persistChatWork(`${item.id}:@new`, true);
      persistChatWork(draftKey, true);
    }
  }

  // An unsent new-chat draft follows the chat when its CLI or account changes before a session exists.
  function carryNewDraft(targetId) {
    const item = selected();
    if (!item || item.sessionId || !targetId || targetId === item.id || draftKey !== `${item.id}:@new`) return;
    hydrate();
    saveDraft();
    const from = draftKey, to = `${targetId}:@new`;
    const value = drafts.get(from);
    drafts.delete(from);
    if (value) drafts.set(to, [...new Set([value, drafts.get(to)].filter(Boolean))].join('\n\n'));
    if (annotations?.get(from).length) {
      const items = new Map(annotations.get(to).map(item => [item.id, item]));
      for (const item of annotations.get(from)) items.set(item.id, item);
      annotations.set(to, [...items.values()]);
      annotations.set(from, []);
    }
    draftKey = null;
    persistChatWork(from, true);
    persistChatWork(to, true);
  }

  return { consumeDraft, restoreDraft, promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment };
}
