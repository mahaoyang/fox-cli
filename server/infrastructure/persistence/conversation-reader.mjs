import { referencedPaths } from '../../domain/attachment-references.mjs';
import { compactToolHistory } from '../../domain/tool-history.mjs';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createConversationPages } from './conversation-pages.mjs';
const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
const pages = createConversationPages(db);
const history = db.prepare('SELECT events FROM conversations WHERE profile=? AND session=?');
parentPort.on('message', ({ id, profile, session, before, references }) => {
  try {
    if (references) {
      const events = references.events ?? compactToolHistory(JSON.parse(history.get(profile, session).events));
      const hits = referencedPaths(references.files, references.context, events);
      return parentPort.postMessage({ id, page: hits });
    }
    pages.read(profile, session, before, page => parentPort.postMessage({ id, page }));
  }
  catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
