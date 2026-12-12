import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createConversationPersistence } from '../server/infrastructure/persistence/conversations.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-writer-recovery-'));
const file = path.join(directory, 'sessions.json');
const conversations = new Map(), sessions = new Map();
const instances = new Map([['p', {}]]);
const statuses = [];
let crashes = 1;
await fs.writeFile(file, JSON.stringify([['p', [{ sessionId: 's', events: [{ text: 'original' }] }], 's']]));
const createWriter = options => crashes-- > 0
  ? new Worker(`require('node:worker_threads').parentPort.once('message', () => process.exit(13))`, { eval: true })
  : new Worker(new URL('../server/infrastructure/persistence/conversation-worker.mjs', import.meta.url), options);
const open = () => createConversationPersistence({
  file, conversations, sessions, instances, createWriter,
  onWriteStatus: message => statuses.push(message),
});
const store = open();
try {
  await store.save();
  assert.deepEqual(statuses, []);
  // Start a fresh store so the next checkpoint must launch a new writer.
  await store.close();
  conversations.clear(); sessions.clear(); crashes = 3;
  const recovery = open();
  try {
    conversations.get('p').get('s').events = [{ text: 'unsaved change' }];
    await assert.rejects(recovery.save(), /Worker 意外退出/);
    assert.match(recovery.writeStatus(), /Worker 意外退出/);
    await recovery.save();
    assert.equal(statuses.at(-1), null);
    const db = new DatabaseSync(recovery.databaseFile, { readOnly: true });
    try {
      assert.deepEqual(JSON.parse(db.prepare('SELECT events FROM conversations').get().events), [{ text: 'unsaved change' }]);
    } finally { db.close(); }
  } finally { await recovery.close(); }
} finally {
  await store.close();
  await fs.rm(directory, { recursive: true, force: true });
}
console.log('PASS: crash retry, retry exhaustion notification, and dirty history saved after worker recovery');
