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
const saveTags = db.prepare("INSERT OR REPLACE INTO store_info(key,value) VALUES ('session_tags', ?)");
const initialize = db.prepare("INSERT OR REPLACE INTO store_info(key,value) VALUES ('initialized','1')");
// Keep only committed metadata. A different SQLite connection writing to
// the database invalidates the cache, as does restarting this worker.
const dataVersion = db.prepare('PRAGMA data_version');
let committed, committedVersion;
parentPort.on('message', ({ version, profiles, rows, tagCatalog }) => {
  try {
    db.exec('BEGIN IMMEDIATE; DELETE FROM checkpoint_keys;');
    const currentVersion = dataVersion.get().data_version;
    const previous = currentVersion === committedVersion ? committed : undefined;
    if (tagCatalog !== previous?.tagCatalog) saveTags.run(tagCatalog);
    const next = { tagCatalog, profiles: JSON.stringify(profiles), metadata: new Map() };
    if (previous?.profiles !== next.profiles) {
      db.exec('DELETE FROM profiles');
      for (const [id, active] of profiles) profile.run(id, active ?? null);
    }
    for (const row of rows) {
      keep.run(row.profile, row.session);
      const key = JSON.stringify([row.profile, row.session]);
      const metadata = JSON.stringify(row.metadata);
      next.metadata.set(key, metadata);
      if (row.events === undefined && previous?.metadata.get(key) === metadata) continue;
      upsert.run(row.profile, row.session, metadata, row.events === undefined ? null : JSON.stringify(row.events));
      if (row.events !== undefined) pages.write(row.profile, row.session, row.events);
    }
    db.exec('DELETE FROM conversations WHERE NOT EXISTS (SELECT 1 FROM checkpoint_keys k WHERE k.profile=conversations.profile AND k.session=conversations.session)');
    if (!previous) initialize.run();
    db.exec('COMMIT');
    committed = next;
    committedVersion = currentVersion;
    parentPort.postMessage({ version });
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    parentPort.postMessage({ version, error: error.message });
  }
});
