import { $ } from './ui.js';

// Draft and queue persistence is scoped by profile/session, with deletion cleanup.
export function createChatStorage({ selected, getQueueEditor, clearQueueEditor, resources, annotations }) {
  const drafts = new Map();
  const promptQueues = new Map();
  const snapshots = new Map();
  const snapshot = (draft, queue) => JSON.stringify({ draft: draft || '', queue: queue || [] });
  function hydrate() {
    const changed = new Set();
    for (const [key, value] of resources.records) {
      const next = snapshot(value.draft, value.queue);
      if (snapshots.get(key) === next) continue;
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
  function persistChatWork() {
    try {
      const queues = Object.fromEntries([...promptQueues].filter(([, entries]) => entries.length).map(([key, entries]) =>
        [key, entries.map(({ editing, ...entry }) => entry)]));
      // Persist edits before blur as well as committed queue text.
      const activeQueueEditor = getQueueEditor();
      if (activeQueueEditor) {
        for (const entries of Object.values(queues)) {
          const entry = entries.find(entry => entry.id === activeQueueEditor.entry.id);
          if (entry) entry.text = activeQueueEditor.editor.value;
        }
      }
      // Only keys this module already knows are written. A record accepted from the server but not hydrated yet
      // has no local snapshot, and writing its empty local draft would overwrite the server copy (e.g. a transferred draft).
      for (const key of new Set([...snapshots.keys(), ...drafts.keys(), ...promptQueues.keys()])) {
        const draft = drafts.get(key) || '', queue = queues[key] || [];
        const next = snapshot(draft, queue);
        if (snapshots.get(key) !== next) {
          resources.set(key, { draft, queue });
          snapshots.set(key, next);
        }
      }
    } catch {}
  }
  function saveDraft() {
    if (draftKey) {
      const input = $('#prompt-input');
      const value = annotations ? annotations.migrate(draftKey, input.value) : input.value;
      if (value !== input.value) input.value = value;
      if (value) drafts.set(draftKey, value); else drafts.delete(draftKey);
    }
    persistChatWork();
    document.dispatchEvent(new CustomEvent('composer-draft-change', { detail: { key: draftKey, value: $('#prompt-input').value } }));
  }
  function consumeDraft(key, body) {
    const input = $('#prompt-input');
    const visible = draftKey === key;
    const current = visible ? input.value : drafts.get(key) || '';
    if (current !== body) return;
    drafts.delete(key);
    if (visible) input.value = '';
    persistChatWork();
  }
  function restoreDraft(key, body) {
    const input = $('#prompt-input');
    const visible = draftKey === key;
    if ((visible ? input.value : drafts.get(key) || '') || !resources.records.has(key)) return;
    if (body) drafts.set(key, body);
    if (visible) input.value = body;
    persistChatWork();
  }
  // Async attachment results belong to their captured draft, even after navigation.
  function insertAttachment({ profileId, sessionId, before, start, stop }, text) {
    const key = `${profileId}:${sessionId}`;
    if (!resources.records.has(key)) return;
    const visible = currentDraftKey() === key && draftKey === key;
    const input = $('#prompt-input');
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
    } else persistChatWork();
  }
  function replaceAttachment(placeholder, replacement) {
    if (!placeholder) return false;
    let replaced = false;
    const input = $('#prompt-input');
    const current = input?.value || '';
    const idx = current.indexOf(placeholder);
    if (idx >= 0) {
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
    let draftsChanged = false;
    for (const [key, value] of drafts.entries()) {
      if (typeof value === 'string' && value.includes(placeholder)) {
        const next = value.replace(placeholder, replacement);
        if (next) drafts.set(key, next);
        else drafts.delete(key);
        draftsChanged = true;
        replaced = true;
      }
    }
    if (draftsChanged) persistChatWork();
    return replaced;
  }
  function syncDraft() {
    const changed = hydrate();
    const key = currentDraftKey();
    if (key === draftKey) {
      if (changed.has(key)) {
        const input = $('#prompt-input');
        const raw = drafts.get(key) || '';
        const next = annotations ? annotations.migrate(key, raw) : raw;
        if (next !== raw) drafts.set(key, next);
        // Streaming metadata must not replace an actively edited draft (including IME text).
        if (input.value !== next) {
          if (document.activeElement === input) saveDraft();
          else input.value = next;
        }
      }
      return;
    }
    saveDraft(); draftKey = key;
    const input = $('#prompt-input');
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
    persistChatWork();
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
      persistChatWork();
    }
  }

  // An unsent new-chat draft follows the chat when its CLI or account changes before a session exists.
  // It replaces any draft already waiting on the target. An empty draft leaves the target draft untouched.
  function carryNewDraft(targetId) {
    const item = selected();
    if (!item || item.sessionId || !targetId || targetId === item.id || draftKey !== `${item.id}:@new`) return;
    hydrate();
    saveDraft();
    const from = draftKey, to = `${targetId}:@new`;
    const value = drafts.get(from);
    drafts.delete(from);
    if (value) drafts.set(to, value);
    if (annotations?.get(from).length) { annotations.set(to, annotations.get(from)); annotations.set(from, []); }
    draftKey = null;
    persistChatWork();
  }

  return { consumeDraft, restoreDraft, promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment };
}
