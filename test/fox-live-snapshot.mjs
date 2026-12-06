import { readLiveObservation } from '../server/infrastructure/files/live-observation.mjs';
import { createLiveStore, liveRequestDigest } from '../server/infrastructure/persistence/live.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLiveService } from '../server/application/live/service.mjs';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-live-snapshot-'));
const conversations = new Map([['p', new Map([['s', {}]])]]);
const start = () => createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation, DATA, conversations, publish: () => {} });
let service;
try {
  service = start();
  // Merely requesting instructions must produce a readable mailbox, before any mutation.
  service.context('p', 's');
  const dir = service.directory('p', 's');
  const snapshot = path.join(dir, 'snapshot.json');
  const initial = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
  assert.equal(initial.protocol, 'fox-live/v1');
  assert.equal(initial.revision, 0);
  assert.equal(initial.graph, null);
  assert.deepEqual(initial.events, []);
  service.dispose();

  // Legacy mailboxes have owner/connection files but no persisted snapshot.
  fs.unlinkSync(snapshot);
  service = start();
  assert.deepEqual(JSON.parse(fs.readFileSync(snapshot, 'utf8')), initial);
  const response = service.request('p', 's', {
    protocol: 'fox-live/v1', requestId: 'persisted', type: 'flow.replace', baseRevision: 0,
    payload: { graph: { nodes: [{ id: 'a', title: '保留交付物', status: 'done',
      artifacts: [{ label: '产物', path: path.join(DATA, 'result.txt'), kind: 'file' }] }], edges: [] } }
  });
  assert.equal(response.ok, true);
  const saved = fs.readFileSync(snapshot, 'utf8');
  service.dispose();
  service = start();
  assert.equal(fs.readFileSync(snapshot, 'utf8'), saved);
  assert.equal(service.snapshot('p', 's').graph.nodes[0].status, 'done');
  assert.deepEqual(service.request('p', 's', {
    protocol: 'fox-live/v1', requestId: 'persisted', type: 'flow.replace', baseRevision: 0,
    payload: { graph: { nodes: [{ id: 'a', title: '保留交付物', status: 'done',
      artifacts: [{ label: '产物', path: path.join(DATA, 'result.txt'), kind: 'file' }] }], edges: [] } }
  }), response);
  service.dispose();

  // Invalid persisted data must surface an error instead of silently becoming an empty graph.
  fs.writeFileSync(snapshot, '{invalid');
  service = start();
  assert.throws(() => service.context('p', 's'), /无法读取存储/);
  assert.equal(fs.readFileSync(snapshot, 'utf8'), '{invalid');
  console.log('PASS: instruction mailbox initialization, legacy recovery, state/receipt preservation and corrupt snapshot protection');
} finally {
  service?.dispose();
  fs.rmSync(DATA, { recursive: true, force: true });
}
