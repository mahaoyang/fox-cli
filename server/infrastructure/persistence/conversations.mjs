import { referenceContext } from '../../domain/attachment-references.mjs';
import { createConversationPages } from './conversation-pages.mjs';
import { createLazyHistory } from '../../foundation/lazy-history.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { readJson } from './json.mjs';
import { compactToolHistory } from '../../domain/tool-history.mjs';
import { conversationMetadata } from '../../domain/conversation-record.mjs';
import { historyContext, historyPage } from '../../domain/history-page.mjs';
import { createCheckpointScheduler } from '../../foundation/checkpoint-scheduler.mjs';

// Metadata stays resident; event arrays are loaded only for the selected or busy
// sessions. One Worker owns transactional writes. The legacy JSON is retained.
const defaultWriter = options => new Worker(new URL('./conversation-worker.mjs', import.meta.url), options);

export function createConversationPersistence({
  file, conversationState, conversations, instances, sessions, delayMs = 500, maxIdleHistories = 8,
  canEvict = () => true, onWriteStatus = () => {}, createWriter = defaultWriter,
}) {
  const databaseFile = path.join(path.dirname(file), 'sessions.sqlite');
  const db = new DatabaseSync(databaseFile);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS store_info(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, active TEXT);
    CREATE TABLE IF NOT EXISTS conversations(profile TEXT, session TEXT, metadata TEXT NOT NULL, events TEXT,
      PRIMARY KEY(profile, session));`);
  for (const name of [databaseFile, databaseFile + '-wal', databaseFile + '-shm']) {
    try { fs.chmodSync(name, 0o600); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const tagCatalog = JSON.parse(db.prepare("SELECT value FROM store_info WHERE key='session_tags'").get()?.value || 'null') ?? { revision: 0, tags: [] };
  const transcriptIndex = createConversationPages(db);
  const initialized = Boolean(db.prepare("SELECT value FROM store_info WHERE key='initialized'").get());
  const history = db.prepare('SELECT events FROM conversations WHERE profile=? AND session=?');
  const histories = createLazyHistory({
    maxIdle: maxIdleHistories,
    normalize: compactToolHistory,
    changed: () => schedule(),
    contains: (id, entry) => conversations.get(id)?.get(entry.sessionId) === entry,
    canEvict: (id, entry) => !entry.restoring && canEvict(id, entry.sessionId),
    load(id, entry) {
      const row = history.get(id, entry.sessionId);
      if (!row || row.events === null) throw new Error(`会话历史不存在: ${id}/${entry.sessionId}`);
      return JSON.parse(row.events);
    },
  });
  function load() {
    if (initialized) {
      for (const row of db.prepare('SELECT profile, session, metadata FROM conversations').iterate()) {
        if (!instances.has(row.profile)) continue;
        if (!conversationState && !conversations.has(row.profile)) conversations.set(row.profile, new Map());
        const entry = { ...JSON.parse(row.metadata), disconnected: true };
        histories.attach(row.profile, entry, true);
        if (conversationState) conversationState.put(row.profile, entry); else conversations.get(row.profile).set(row.session, entry);
      }
      for (const { id, active } of db.prepare('SELECT id, active FROM profiles').iterate()) {
        const entry = conversations.get(id)?.get(active);
        if (entry && !entry.archivedAt) { if (conversationState) conversationState.select(id, active); else sessions.set(id, active); }
      }
    } else {
      for (const [id, entries, active] of readJson(file, [])) {
        if (!instances.has(id)) continue;
        const rows = new Map();
        for (const original of entries) {
          const entry = { ...original, disconnected: true };
          histories.attach(id, entry); rows.set(entry.sessionId, entry);
        }
        if (conversationState) conversationState.restore(id, rows.values(), active && rows.has(active) && !rows.get(active).archivedAt ? active : null);
        else { conversations.set(id, rows); if (active && rows.has(active) && !rows.get(active).archivedAt) sessions.set(id, active); }
      }
    }
  }
  // Validate legacy input before creating a Worker; a failed migration never
  // replaces its source or marks the database initialized.
  try { load(); } catch (error) { db.close(); throw error; }
  let worker, active, closed = false, closing, writeError = null;
  function reportWrite(error) {
    const message = error?.message ?? null;
    if (message === writeError) return;
    writeError = message;
    if (error) console.error(`无法保存会话: ${message}`);
    onWriteStatus(message);
  }
  function settleWrite(error) {
    const job = active;
    active = undefined;
    worker?.unref();
    if (error) {
      reportWrite(error);
      job.reject(error);
    } else {
      for (const [entry, revision] of job.saved) histories.acknowledge(entry, revision);
      reportWrite(null);
      try { histories.evict(); } catch (error) { console.error(`无法释放会话缓存: ${error.message}`); }
      job.resolve();
    }
  }
  function startWriter() {
    const current = createWriter({ workerData: { file: databaseFile } });
    let failure;
    current.on('message', ({ version, error }) => {
      if (closed || worker !== current || active?.message.version !== version) return;
      settleWrite(error ? new Error(error) : null);
    });
    current.on('error', error => { failure = error; });
    current.on('exit', code => {
      if (closed || worker !== current) return;
      worker = undefined;
      const error = failure ?? new Error(`会话存储 Worker 意外退出 (${code})`);
      if (!active) {
        console.error(error.message);
        return;
      }
      if (active.retries++ >= 2) { settleWrite(error); return; }
      // Event arrays can mutate while a Worker is writing. Capture matching
      // metadata, histories and acknowledgement revisions again for the retry.
      try {
        const { saved, ...message } = snapshot(active.message.version);
        Object.assign(active, { saved, message });
      } catch (error) { settleWrite(error); return; }
      postCheckpoint();
    });
    return current;
  }
  function postCheckpoint() {
    try {
      worker ??= startWriter();
      worker.ref();
      worker.postMessage(active.message);
    } catch (error) { settleWrite(error); }
  }
  const scheduler = createCheckpointScheduler({
    delayMs,
    onError: reportWrite,
    submit(version) {
      const { saved, ...message } = snapshot(version);
      return new Promise((resolve, reject) => {
        active = { message, saved, resolve, reject, retries: 0 };
        postCheckpoint();
      });
    },
  });
  function snapshot(version) {
    const rows = [], profiles = [], saved = [];
    for (const [id, entries] of conversations) {
      if (!instances.has(id)) continue;
      profiles.push([id, sessions.get(id)]);
      for (const entry of entries.values()) {
        histories.attach(id, entry);
        const cache = histories.capture(entry);
        const row = { profile: id, session: entry.sessionId, metadata: conversationMetadata(entry) };
        if (cache.dirty) { row.events = cache.events; saved.push([entry, cache.revision]); }
        rows.push(row);
      }
    }
    return { version, profiles, rows, saved, tagCatalog: JSON.stringify(tagCatalog) };
  }
  let reader, readSequence = 0;
  const reads = new Map();
  function failReader(error) {
    for (const { reject } of reads.values()) reject(error);
    reads.clear();
    reader = undefined;
  }
  function requestRead(payload) {
    if (closed) throw new Error('会话存储已关闭');
    if (!reader) {
      reader = new Worker(new URL('./conversation-reader.mjs', import.meta.url), { workerData: { file: databaseFile } });
      const current = reader;
      current.on('message', ({ id, page, error }) => {
        const request = reads.get(id);
        if (!request) return;
        reads.delete(id);
        if (!reads.size) current.unref();
        if (error) request.reject(new Error(error)); else request.resolve(page);
      });
      current.on('error', error => { if (reader === current) failReader(error); });
      current.on('exit', () => { if (reader === current) failReader(new Error('会话历史读取已停止')); });
    }
    const id = ++readSequence;
    reader.ref();
    return new Promise((resolve, reject) => {
      reads.set(id, { resolve, reject });
      try { reader.postMessage({ id, ...payload }); }
      catch (error) {
        reads.delete(id);
        if (!reads.size) reader.unref();
        reject(error);
      }
    });
  }
  function readAttachmentReferences(profile, entry, files) {
    histories.attach(profile, entry);
    const current = histories.capture(entry);
    return requestRead({ profile, session: entry.sessionId, references: {
      files, context: referenceContext(entry), events: current.dirty ? current.events : undefined,
    } });
  }
  async function readTranscriptPage(profile, entry, { before, historyVersion } = {}) {
    for (;;) {
      const version = entry.historyVersion;
      if (before != null && historyVersion !== version) return { historyVersion: version, stale: true };
      if (before == null && historyVersion === version) return { historyVersion: version };
      const current = histories.capture(entry);
      const page = current.dirty
        ? historyPage(current.events, before, before == null ? historyContext(current.events) : undefined)
        : transcriptIndex.readIndexed(profile, entry.sessionId, before) ?? await requestRead({ profile, session: entry.sessionId, before });
      if (entry.historyVersion === version) return { ...page, historyVersion: version };
    }
  }
  function schedule() { scheduler.schedule(); }
  function close() {
    if (closing) return closing;
    closed = true;
    scheduler.stop(new Error('会话存储已关闭'));
    active?.reject(new Error('会话存储已关闭'));
    active = undefined;
    worker?.ref();
    const reading = reader;
    failReader(new Error('会话存储已关闭'));
    closing = Promise.all([worker?.terminate(), reading?.terminate()]).finally(() => { histories.dispose(); db.close(); });
    return closing;
  }
  return { tagCatalog, readAttachmentReferences, readTranscriptPage, writeStatus: () => writeError, save: scheduler.save, checkpoint: scheduler.checkpoint, schedule, close, databaseFile };
}
