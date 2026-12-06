export function createSessionResultHandler({
  $, state, resources, saveDraft, saveTabOrder, tabOrder, tabKey, renderSessions,
  conversationScope, migrateNewDraft, sessionTools, persistChatWork, rememberActiveTab,
  acceptSession, renderMessages,
}) {
  return function applyCreatedSession(item, data, activate = true) {
    const entry = data.entry || { sessionId: data.sessionId, title: `会话 ${1 + Math.max(0, ...state.instances.flatMap(profile => (profile.conversations || []).map(row => Number(/^会话 (\d+)$/.exec(row.title || '')?.[1]) || 0)))}`, cwd: data.session.cwd, createdAt: new Date().toISOString(), session: data.session };
    if (entry.workState) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState);
    item.conversations ||= [];
    if (!item.conversations.some(c => c.sessionId === entry.sessionId)) item.conversations.push(entry);
    // /clear deletes the old conversation; the new tab takes its place.
    if (data.previousSessionId && data.previousSessionId !== entry.sessionId) {
      // Carry the unsent draft into the replacement conversation, including edits made while clearing.
      if (state.selected === item.id && item.sessionId === data.previousSessionId) {
        saveDraft();
        resources.set(`${item.id}:${entry.sessionId}`, { draft: $('#prompt-input').value });
      }
      saveTabOrder(tabOrder().map(key => key === tabKey(item.id, data.previousSessionId) ? tabKey(item.id, entry.sessionId) : key));
      item.conversations = item.conversations.filter(c => c.sessionId !== data.previousSessionId);
    }
    if (!activate) { renderSessions(); return; }
    conversationScope.invalidate();
    if (state.selected === item.id) {
      migrateNewDraft(item, data.sessionId);
      sessionTools.migrateNewSession(item.id, data.sessionId);
    }
    if (state.selected === item.id) { persistChatWork();  }
    item.sessionId = data.sessionId;
    if (state.selected === item.id) rememberActiveTab();
    if (state.selected !== item.id) return;
    state.messages = []; acceptSession(data.session); renderSessions(); renderMessages();
  };
}
