import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCheckpointWriter } from '../server/storage.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-checkpoint-'));
const file = path.join(directory, 'sessions.json');
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
try {
  const writer = createCheckpointWriter(file);
  const first = writer.checkpoint({ text: 'first' });
  writer.checkpoint({ text: 'second' });
  writer.checkpoint({ text: 'latest' });
  await first;
  assert.deepEqual(read(), { text: 'latest' });
  const stale = writer.checkpoint({ text: 'stale' });
  writer.save({ text: 'explicit save' });
  await stale;
  assert.deepEqual(read(), { text: 'explicit save' });
  const beforeShutdown = writer.checkpoint({ text: 'streaming' });
  writer.checkpoint({ text: 'queued' });
  writer.save({ text: 'shutdown' });
  await beforeShutdown;
  assert.deepEqual(read(), { text: 'shutdown' });
  assert.deepEqual(fs.readdirSync(directory), ['sessions.json']);
  console.log('PASS: checkpoints coalesce; explicit and shutdown saves cannot be overwritten by stale asynchronous writes');
} finally { fs.rmSync(directory, { recursive: true, force: true }); }
