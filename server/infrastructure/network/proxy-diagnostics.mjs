// Connection failures are diagnostics; process/startup failures determine availability.
export function createProxyDiagnostics({ limit = 80, now = Date.now } = {}) {
  const records = new Map();
  function record(id, text) {
    const connection = /\bconnection(?: upload| download)?(?: closed|:)/i.test(text) || /\bconnection (?:upload|download) closed:/i.test(text);
    const category = connection ? 'connection' : 'runtime';
    if (!records.has(id)) records.set(id, { total: 0, connectionErrors: 0, recent: [] });
    const entry = records.get(id);
    entry.total++;
    if (connection) entry.connectionErrors++;
    entry.recent.push({ at: now(), category, text });
    if (entry.recent.length > limit) entry.recent.splice(0, entry.recent.length - limit);
    return { source: 'proxy', category, text: `sing-box: ${text}`, notify: !connection };
  }
  function get(id) { const entry = records.get(id); return entry ? { ...entry, recent: entry.recent.map(line => ({ ...line })) } : { total: 0, connectionErrors: 0, recent: [] }; }
  function forget(id) { records.delete(id); }
  return { record, get, forget };
}
