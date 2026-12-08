import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createConversationPersistence } from '../server/infrastructure/persistence/conversations.mjs';

const dir = await mkdtemp(join(tmpdir(), 'fox-history-paging-'));
const file = join(dir, 'sessions.json');
const instances = new Map([['p', { id: 'p' }]]);
const sessions = new Map();
const makeEvents = length => Array.from({ length }, (_, i) => ({ sessionId: 's', update: {
  sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `event ${i} ${'x'.repeat(1800)}` },
} }));
const events = makeEvents(10000);
let store;
try {
  let conversations = new Map([['p', new Map([['s', { sessionId: 's', events }]])]]);
  store = createConversationPersistence({ file, conversations, instances, sessions });
  await store.save();
  await store.close();
  const db = new DatabaseSync(join(dir, 'sessions.sqlite'));
  // Existing installs have a JSON history but no page index.
  db.exec('DELETE FROM conversation_page_index; DELETE FROM conversation_pages');
  db.close();
  conversations = new Map();
  store = createConversationPersistence({ file, conversations, instances, sessions, maxIdleHistories: 0 });
  const entry = conversations.get('p').get('s');
  const started = performance.now();
  const recent = await store.readTranscriptPage('p', entry);
  const initialMs = performance.now() - started;
  assert.equal(recent.events.length, 64);
  assert.equal(recent.start, events.length - 64);
  assert.deepEqual(recent.events.at(-1), events.at(-1));
  assert.equal((await store.readTranscriptPage('p', entry, { historyVersion: recent.historyVersion })).events, undefined);
  const before = await store.readTranscriptPage('p', entry, { before: recent.before, historyVersion: recent.historyVersion });
  assert.deepEqual(before.events, events.slice(before.start, recent.start));
  assert.equal((await store.readTranscriptPage('p', entry, { before: 0, historyVersion: recent.historyVersion })).before, null);
  const warmStart = performance.now();
  const indexed = await store.readTranscriptPage('p', entry);
  assert.equal(indexed.start, recent.start);
  const indexedMs = performance.now() - warmStart;
  // An in-memory revision can be ahead of the WAL checkpoint.
  entry.events = [...entry.events, { sessionId: 's', update: { sessionUpdate: 'usage_update', used: 408, size: 1000 } }];
  const stale = await store.readTranscriptPage('p', entry, { before: recent.before, historyVersion: recent.historyVersion });
  assert.equal(stale.stale, true);
  const dirty = await store.readTranscriptPage('p', entry);
  assert.equal(dirty.events.at(-1).update.used, 408);
  assert.equal(dirty.context.used, 408);
  assert.equal((await store.readTranscriptPage('p', entry, { before: dirty.before, historyVersion: dirty.historyVersion })).events.length, 64);
  console.log(`PASS: recent and earlier history pages, legacy indexing, revision validation and dirty reads (${initialMs.toFixed(1)}ms cold, ${indexedMs.toFixed(1)}ms indexed for 10000 events)`);
} finally {
  await store?.close();
  await rm(dir, { recursive: true, force: true });
}
