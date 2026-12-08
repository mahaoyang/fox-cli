import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createConversationPages } from './conversation-pages.mjs';
const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; CREATE TEMP TABLE checkpoint_keys(profile TEXT, session TEXT, PRIMARY KEY(profile, session));');
const pages = createConversationPages(db);
const profile = db.prepare('INSERT INTO profiles(id, active) VALUES (?, ?)');
const upsert = db.prepare(`INSERT INTO conversations(profile, session, metadata, events) VALUES (?, ?, ?, ?)
 ON CONFLICT(profile,session) DO UPDATE SET metadata=excluded.metadata, events=COALESCE(excluded.events,conversations.events)
 WHERE conversations.metadata <> excluded.metadata OR excluded.events IS NOT NULL`);
const keep = db.prepare('INSERT INTO checkpoint_keys VALUES (?, ?)');
const initialize = db.prepare("INSERT OR REPLACE INTO store_info(key,value) VALUES ('initialized','1')");
parentPort.on('message', ({ version, profiles, rows }) => {
  try {
    db.exec('BEGIN IMMEDIATE; DELETE FROM profiles; DELETE FROM checkpoint_keys;');
    for (const [id, active] of profiles) profile.run(id, active ?? null);
    for (const row of rows) {
      keep.run(row.profile, row.session);
      upsert.run(row.profile, row.session, JSON.stringify(row.metadata), row.events === undefined ? null : JSON.stringify(row.events));
      if (row.events !== undefined) pages.write(row.profile, row.session, row.events);
    }
    db.exec('DELETE FROM conversations WHERE NOT EXISTS (SELECT 1 FROM checkpoint_keys k WHERE k.profile=conversations.profile AND k.session=conversations.session)');
    initialize.run();
    db.exec('COMMIT');
    parentPort.postMessage({ version });
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    parentPort.postMessage({ version, error: error.message });
  }
});
