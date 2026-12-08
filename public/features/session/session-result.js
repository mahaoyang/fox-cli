export function createSessionResultHandler({
  $, state, resources, saveTabOrder, tabOrder, tabKey, renderSessions,
  conversationScope, migrateNewDraft, sessionTools, persistChatWork, rememberActiveTab,
  acceptSession, renderMessages, loadSession, invalidateSession, forgetTabReply, clearChatWork, releaseActivity,
}) {
  const replacements = new Set();
  return function applyCreatedSession(item, data, activate = true) {
    const entry = data.entry || { sessionId: data.sessionId, title: `会话 ${1 + Math.max(0, ...state.instances.flatMap(profile => (profile.conversations || []).map(row => Number(/^会话 (\d+)$/.exec(row.title || '')?.[1]) || 0)))}`, cwd: data.session.cwd, createdAt: new Date().toISOString(), session: data.session };
    if (data.previousSessionId) {
      const key = tabKey(item.id, data.previousSessionId);
      // The same replacement can arrive through SSE and the response to the request.
      if (replacements.has(key)) return;
      replacements.add(key);
      if (replacements.size > 128) replacements.delete(replacements.values().next().value);
    }
    if (entry.workState) resources.accept(`${item.id}:${entry.sessionId}`, entry.workState);
    item.conversations ||= [];
    if (!item.conversations.some(c => c.sessionId === entry.sessionId)) item.conversations.push(entry);
    if (data.previousSessionId && data.previousSessionId !== entry.sessionId) {
      // Preserve composer edits made while the replacement was being created.
      if (state.selected === item.id && item.sessionId === data.previousSessionId) {
        activate = true;
        const draft = $('#prompt-input').value;
        const oldKey = tabKey(item.id, data.previousSessionId);
        const previousWork = resources.get(oldKey);
        const changes = {};
        if (draft !== (entry.workState?.draft || '')) changes.draft = draft;
        if (previousWork.annotations !== undefined &&
            JSON.stringify(previousWork.annotations) !== JSON.stringify(entry.workState?.annotations || [])) {
          changes.annotations = previousWork.annotations;
        }
        if (Object.keys(changes).length) resources.set(tabKey(item.id, entry.sessionId), changes);
      }
      const removed = data.removed || [{ profileId: item.id, sessionId: data.previousSessionId }];
      const retired = new Set(removed.map(row => tabKey(row.profileId, row.sessionId)));
      const previousKey = tabKey(item.id, data.previousSessionId);
      const keys = tabOrder().flatMap(key => key === previousKey
        ? [entry.handoffGroup ? `handoff:${entry.handoffGroup}` : tabKey(item.id, entry.sessionId)]
        : retired.has(key) ? [] : [key]);
      saveTabOrder([...new Set(keys)]);
      for (const { profileId, sessionId } of removed) {
        const profile = state.instances.find(row => row.id === profileId);
        if (!profile) continue;
        if (profileId !== item.id && profile.sessionId === sessionId) profile.sessionId = null;
        profile.conversations = (profile.conversations || []).filter(row => row.sessionId !== sessionId);
        invalidateSession(profileId, sessionId);
        forgetTabReply(profileId, sessionId);
        clearChatWork(profileId, sessionId);
        releaseActivity(tabKey(profileId, sessionId));
      }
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
    if (data.previousSessionId) {
      void loadSession(data.sessionId, { connect: false }).catch(() => {});
    }
  };
}
