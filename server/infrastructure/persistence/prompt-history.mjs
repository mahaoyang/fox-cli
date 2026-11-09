import { readJson, writeJson } from './json.mjs';

// Bounded history per conversation.
export function createPromptHistoryStore(file, limit = 50) {
  let records = readJson(file, []);
  if (!Array.isArray(records)) throw new Error('历史命令存储格式无效');
  const loadedCount = records.length;
  const retained = new Map();
  records = records.reverse().filter(row => {
    const count = retained.get(`${row.profileId}:${row.sessionId}`) || 0;
    retained.set(`${row.profileId}:${row.sessionId}`, count + 1);
    return count < limit;
  }).reverse();
  if (records.length !== loadedCount) writeJson(file, records);
  function commit(next) { writeJson(file, next); records = next; }
  return {
    list: (profileId, sessionId) => records.filter(row => row.profileId === profileId && row.sessionId === sessionId).map(row => ({ ...row })),
    add(row) {
      if (records.some(entry => entry.id === row.id)) return;
      const own = records.filter(entry => entry.profileId === row.profileId && entry.sessionId === row.sessionId);
      const remove = new Set(own.slice(0, Math.max(0, own.length - limit + 1)).map(entry => entry.id));
      commit([...records.filter(entry => !remove.has(entry.id)), row]);
    },
    remove(profileId, id, sessionId) { commit(records.filter(row => row.profileId !== profileId || row.sessionId !== sessionId || (id && row.id !== id))); },
  };
}
