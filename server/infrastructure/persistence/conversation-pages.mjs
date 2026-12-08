import { HISTORY_PAGE_SIZE, boundPage, historyContext, historyPage } from '../../domain/history-page.mjs';
import { compactToolHistory } from '../../domain/tool-history.mjs';

export function createConversationPages(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_page_index (
      profile TEXT, session TEXT, length INTEGER NOT NULL, context TEXT, PRIMARY KEY(profile, session)
    );
    CREATE TABLE IF NOT EXISTS conversation_pages (
      profile TEXT, session TEXT, start INTEGER, events TEXT NOT NULL, PRIMARY KEY(profile, session, start)
    );
    CREATE TRIGGER IF NOT EXISTS invalidate_conversation_pages AFTER UPDATE OF events ON conversations
    WHEN OLD.events IS NOT NEW.events BEGIN
      DELETE FROM conversation_page_index WHERE profile=NEW.profile AND session=NEW.session;
    END;
    CREATE TRIGGER IF NOT EXISTS delete_conversation_pages AFTER DELETE ON conversations BEGIN
      DELETE FROM conversation_page_index WHERE profile=OLD.profile AND session=OLD.session;
      DELETE FROM conversation_pages WHERE profile=OLD.profile AND session=OLD.session;
    END;`);
  const manifest = db.prepare('SELECT length, context FROM conversation_page_index WHERE profile=? AND session=?');
  const range = db.prepare('SELECT events, start FROM conversation_pages WHERE profile=? AND session=? AND start BETWEEN ? AND ? ORDER BY start');
  const legacy = db.prepare('SELECT events FROM conversations WHERE profile=? AND session=?');
  const writeManifest = db.prepare('INSERT OR REPLACE INTO conversation_page_index VALUES (?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM conversation_pages WHERE profile=? AND session=? AND start>=?');
  const put = db.prepare(`INSERT INTO conversation_pages VALUES (?, ?, ?, ?)
    ON CONFLICT(profile, session, start) DO UPDATE SET events=excluded.events WHERE conversation_pages.events<>excluded.events`);
  function write(profile, session, events) {
    for (let start = 0; start < events.length; start += HISTORY_PAGE_SIZE) {
      put.run(profile, session, start, JSON.stringify(events.slice(start, start + HISTORY_PAGE_SIZE)));
    }
    trim.run(profile, session, events.length);
    writeManifest.run(profile, session, events.length, JSON.stringify(historyContext(events)) ?? null);
  }
  const align = offset => Math.floor(offset / HISTORY_PAGE_SIZE) * HISTORY_PAGE_SIZE;
  function readIndexed(profile, session, before) {
    db.exec('BEGIN');
    try {
      const row = manifest.get(profile, session);
      if (!row) { db.exec('COMMIT'); return; }
      const end = Math.min(before ?? row.length, row.length);
      const start = Math.max(0, end - HISTORY_PAGE_SIZE);
      const events = end === start ? [] : range.all(profile, session, align(start), align(end - 1))
        .flatMap(page => JSON.parse(page.events).slice(Math.max(0, start - page.start), end - page.start));
      db.exec('COMMIT');
      return boundPage(events, start, before == null && row.context ? JSON.parse(row.context) : undefined);
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }
  const exists = db.prepare('SELECT 1 FROM conversations WHERE profile=? AND session=?');
  function read(profile, session, before, publish) {
    const indexed = readIndexed(profile, session, before);
    if (indexed) return publish(indexed);
    const value = legacy.get(profile, session);
    const events = compactToolHistory(value?.events ? JSON.parse(value.events) : []);
    publish(historyPage(events, before, before == null ? historyContext(events) : undefined));
    if (!value) return;
    try {
      db.exec('BEGIN IMMEDIATE');
      if (!manifest.get(profile, session) && exists.get(profile, session)) write(profile, session, events);
      db.exec('COMMIT');
    } catch {
      // The requested page was already delivered. A later read can retry the index.
      try { db.exec('ROLLBACK'); } catch {}
    }
  }
  return { write, readIndexed, read };
}
