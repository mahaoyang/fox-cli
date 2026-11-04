import { appendHistory } from '../server/domain/history.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConversationPersistence } from '../server/infrastructure/persistence/conversations.mjs';
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-stream-checkpoint-'));
const entry = { sessionId: 's', events: [] };
const options = { file: path.join(directory, 'sessions.json'), instances: new Map([['p', {}]]), conversations: new Map([['p', new Map([['s', entry]])]]), sessions: new Map() };
let store = createConversationPersistence(options);
try {
  let projections = 0;
  Object.defineProperty(entry, "projectionProbe", { enumerable: true, configurable: true, get() { projections++; return true; } });
  const writes = [];
  for (let i = 0; i < 100; i++) { appendHistory(entry, { text: String(i) }); writes.push(store.checkpoint()); }
  store.schedule();
  appendHistory(entry, { text: 'explicit final' });
  await store.save();
  await Promise.all(writes);
  assert.equal(projections, 2, "burst requests build only the active and latest pending metadata snapshots");
  delete entry.projectionProbe;
  await store.close();
  options.conversations = new Map();
  store = createConversationPersistence(options);
  assert.equal(options.conversations.get('p').get('s').events.at(-1).text, 'explicit final');
  const pending = store.checkpoint();
  const rejected = assert.rejects(pending, /已关闭/);
  await store.close(); await rejected;
  await assert.rejects(store.save(), /已关闭/);
  await store.close();
  console.log('PASS: coalesced stream checkpoints, explicit final durability, restart and pending-work cancellation on close');
} finally { await store.close(); await fs.rm(directory, { recursive: true, force: true }); }
