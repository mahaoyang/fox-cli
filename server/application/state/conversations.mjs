import { copySettings } from '../../domain/creation-settings.mjs';
import { sessionWorkSettings } from '../../../shared/policies/settings.js';

export function createConversationCatalog({ conversationState, conversations, sessions, instances, changed, checkpoint }) {
// Default names use the first free positive number across all accounts.
function nextSessionTitle() {
  const used = new Set();
  for (const rows of conversations.values()) {
    for (const row of rows.values()) {
      const number = /^会话 ([1-9]\d*)$/.exec(row.title || '')?.[1];
      if (number) used.add(number);
    }
  }
  let number = 1;
  while (used.has(String(number))) number++;
  return `会话 ${number}`;
}
function rememberSession(id, created, { notify = true, folder } = {}) {
  const name = folder?.replaceAll('\\', '/').split('/').filter(Boolean).at(-1);
  const generated = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(name);
  const entry = { sessionId: created.sessionId, title: name && !generated && !/^[a-z]:$/i.test(name) ? name : nextSessionTitle(), cwd: created.cwd, createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), session: created, events: [], settings: copySettings(instances.get(id).settings), workState: sessionWorkSettings(instances.get(id).settings) };
  conversationState.put(id, entry);
  conversationState.select(id, created.sessionId);
  if (notify) changed(id);
  return entry;
}
function markDisconnected(id) {
  for (const entry of conversations.get(id)?.values() || []) entry.disconnected = true;
  checkpoint();
}
  return { rememberSession, markDisconnected };
}
