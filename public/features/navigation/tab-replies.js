// A workspace subscription carries reply status without attaching to any CLI runtime.
export function createTabReplies({ tabKey, selectedKey, onChange, onExpertSession, onSessionTags, onSessionTitles }) {
  let ready = false;
  const running = new Set(), unread = new Set();
  let background = new Set();
  const completed = new Map();

  function accept(reply, notify) {
    const key = tabKey(reply.profileId, reply.sessionId);
    if (reply.status === 'running') {
      running.add(key);
      return;
    }
    running.delete(key);
    if (reply.kind === 'compact' || reply.status !== 'succeeded') return;
    if (notify && completed.get(key) !== reply.taskId && key !== selectedKey()) unread.add(key);
    completed.set(key, reply.taskId);
  }

  function connect(onWriteStatus) {
    const source = new EventSource('/api/session-replies/events');
    if (onWriteStatus) source.addEventListener('conversation-write-status', event => onWriteStatus(JSON.parse(event.data)));
    source.addEventListener('ready', event => {
      const replies = JSON.parse(event.data);
      running.clear();
      for (const reply of replies) accept(reply, ready);
      const keys = new Set(replies.map(reply => tabKey(reply.profileId, reply.sessionId)));
      for (const key of completed.keys()) if (!keys.has(key)) completed.delete(key);
      ready = true;
      onChange();
    });
    if (onSessionTags) source.addEventListener('session-tags', event => onSessionTags(JSON.parse(event.data)));
    if (onSessionTitles) source.addEventListener('session-titles', event => onSessionTitles(JSON.parse(event.data)));
    if (onExpertSession) source.addEventListener('expert-session', event => onExpertSession(JSON.parse(event.data)));
    source.addEventListener('background', event => {
      background = new Set(JSON.parse(event.data).map(session => tabKey(session.profileId, session.sessionId)));
      onChange();
    });
    source.addEventListener('reply', event => {
      accept(JSON.parse(event.data), true);
      onChange();
    });
  }

  function indicator(profile, sessionId, active) {
    const key = tabKey(profile.id, sessionId);
    if (active) unread.delete(key);
    if (ready ? running.has(key) : profile.activeSessionIds?.includes(sessionId)) return 'running';
    if (background.has(key)) return 'background';
    return unread.has(key) ? 'unread' : 'idle';
  }
  function forget(profileId, sessionId) {
    const key = tabKey(profileId, sessionId);
    running.delete(key);
    unread.delete(key);
    background.delete(key);
    completed.delete(key);
  }
  return { connect, indicator, forget };
}
