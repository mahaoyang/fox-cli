import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createConversationPages } from './conversation-pages.mjs';
const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
const pages = createConversationPages(db);
parentPort.on('message', ({ id, profile, session, before }) => {
  try { pages.read(profile, session, before, page => parentPort.postMessage({ id, page })); }
  catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
