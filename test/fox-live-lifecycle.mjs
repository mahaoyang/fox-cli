import { readLiveObservation } from '../server/infrastructure/files/live-observation.mjs';
import { createLiveStore, liveRequestDigest } from '../server/infrastructure/persistence/live.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLiveService } from '../server/application/live/service.mjs';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-live-lifecycle-'));
const entry = {};
const conversations = new Map([['p', new Map([['s', entry], ['other', {}]])]]);
let finish;
let service;
try {
  service = createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation, DATA, conversations, publish: () => {},
    deliver: () => new Promise(resolve => { finish = resolve; }) });
  const dir = service.directory('p', 's');
  const other = service.directory('p', 'other');
  const artifact = path.join(DATA, 'result.json');
  fs.writeFileSync(artifact, '{"status":"done"}');
  assert.equal(service.request('p', 's', { protocol: 'fox-live/v1', requestId: 'graph',
    type: 'flow.replace', baseRevision: 0, payload: { graph: { nodes: [{ id: 'a', title: '交付',
      artifacts: [{ path: artifact, kind: 'file', label: '保留产物' }] }], edges: [] } } }).ok, true);
  assert.throws(() => service.remove('p', 's'), /永久删除/);
  entry.archivedAt = new Date().toISOString();
  service.scan();
  assert.ok(fs.existsSync(path.join(dir, 'snapshot.json')));
  assert.throws(() => service.snapshot('p', 's'), /归档/);
  delete entry.archivedAt;
  assert.equal(service.snapshot('p', 's').graph.nodes[0].id, 'a');
  const pending = service.annotate('p', 's', { nodeId: 'a', instruction: '调整' });
  conversations.get('p').delete('s');
  service.remove('p', 's');
  service.remove('p', 's'); // Retry deletion is safe.
  finish('delivered');
  await pending;
  service.scan();
  assert.equal(fs.existsSync(dir), false);
  assert.ok(fs.existsSync(other));
  assert.ok(fs.existsSync(artifact));
  service.dispose();
  service = createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation, DATA, conversations, publish: () => {} });
  assert.equal(fs.existsSync(dir), false);
  assert.equal(service.snapshot('p', 'other').revision, 0);
  console.log('PASS: archive retention, restore, owned mailbox deletion, late delivery and external artifact preservation');
} finally {
  service?.dispose();
  fs.rmSync(DATA, { recursive: true, force: true });
}
