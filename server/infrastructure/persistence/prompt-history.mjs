import { readJson, writeJson } from './json.mjs';

// Bounded durable storage, independent of conversation lifetime.
export function createPromptHistoryStore(file, limit = 1000) {
  let records = readJson(file, []);
  if (!Array.isArray(records)) throw new Error('历史命令存储格式无效');
  function commit(next) { writeJson(file, next); records = next; }
  return {
    list: profileId => records.filter(row => row.profileId === profileId).map(row => ({ ...row })),
    add(row) {
      if (records.some(entry => entry.id === row.id)) return;
      const own = records.filter(entry => entry.profileId === row.profileId);
      const remove = new Set(own.slice(0, Math.max(0, own.length - limit + 1)).map(entry => entry.id));
      commit([...records.filter(entry => !remove.has(entry.id)), row]);
    },
    remove(profileId, id) { commit(records.filter(row => row.profileId !== profileId || (id && row.id !== id))); },
  };
}
