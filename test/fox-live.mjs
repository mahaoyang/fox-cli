import { readLiveObservation } from '../server/infrastructure/files/live-observation.mjs';
import { createLiveStore, liveRequestDigest } from '../server/infrastructure/persistence/live.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLiveService } from '../server/application/live/service.mjs';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-live-'));
const conversations = new Map([
  [
    'p',
    new Map([
      ['s', {}],
      ['other', {}]
    ])
  ]
]);
let service;
try {
  const published = [];
  service = createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation,
    DATA,
    conversations,
    publish: (...args) => published.push(args),
    deliver: async () => 'delivered'
  });
  const mailboxDirectory = service.directory('p', 's');
  assert.equal(JSON.parse(fs.readFileSync(path.join(mailboxDirectory, 'snapshot.json'), 'utf8')).revision, 0);
  let index = 0;
  const request = (
    type,
    payload,
    baseRevision = service.snapshot('p', 's').revision,
    requestId = `r-${++index}`
  ) => ({ protocol: 'fox-live/v1', requestId, type, payload, baseRevision });
  const send = (req) => service.request('p', 's', req);
  const graph = {
    nodes: [
      {
        id: 'a',
        title: '实现',
        plan: { goal: '实现功能', acceptance: '行为正确' },
        checks: [{ id: 'c', title: '关键路径' }]
      },
      { id: 'b', title: 'QA' }
    ],
    edges: [{ from: 'a', to: 'b' }]
  };
  const initial = request('flow.replace', { graph });
  assert.equal(send(initial).ok, true);
  assert.deepEqual(send(initial), send(initial));
  assert.throws(() => send({ ...initial, payload: {} }), /requestId/);
  assert.equal(
    send(request('node.update', { nodeId: 'a', update: { status: 'running' } }, 0)).code,
    'revision_conflict'
  );
  assert.equal(service.snapshot('p', 'other').graph, null);
  assert.equal(
    send(
      request('flow.patch', {
        edges: [
          { from: 'a', to: 'b' },
          { from: 'b', to: 'a' }
        ]
      })
    ).ok,
    false
  );
  assert.equal(service.snapshot('p', 's').graph.edges.length, 1);
  const story = { title: '故事', shots: [{ id: 'a', title: '开场' }] };
  assert.equal(send(request('storybook.replace', { graph: story })).ok, true);
  assert.equal(service.snapshot('p', 's').storybook.shots[0].title, '开场');
  assert.equal(service.snapshot('p', 's').graph.nodes[0].title, '实现');
  assert.equal(send(request('storybook.replace', { graph: story }, 0)).code, 'revision_conflict');
  assert.equal(send(request('storybook.replace', { graph: { shots: [] } })).ok, false);
  assert.equal(service.snapshot('p', 's').storybook.shots[0].title, '开场');
  assert.match(service.context('p', 's', 'storybook'), /storybook.replace/);
  assert.equal(service.snapshot('p', 'other').storybook, undefined);
  const progress = path.join(DATA, 'progress.json');
  assert.equal(
    send(
      request('watch.create', {
        watchId: 'build',
        nodeId: 'a',
        source: { kind: 'json-file', path: progress }
      })
    ).ok,
    true
  );
  service.scan();
  assert.equal(service.snapshot('p', 's').graph.nodes[0].observation.status, 'waiting');
  fs.writeFileSync(progress, JSON.stringify({ status: 'running', progress: 45, message: '构建中' }));
  service.scan();
  assert.equal(service.snapshot('p', 's').graph.nodes[0].observation.progress, 45);
  send(
    request('node.update', { nodeId: 'a', update: { summary: '文字更新', observation: { progress: 99 } } })
  );
  assert.equal(service.snapshot('p', 's').graph.nodes[0].observation.progress, 45);
  const event = await service.annotate('p', 's', { nodeId: 'a', instruction: '调整参数' });
  assert.equal(event.delivery, 'delivered');
  send(request('events.ack', { throughSeq: event.seq }));
  assert.equal(service.snapshot('p', 's').events[0].delivery, 'processed');
  send(
    request('check.update', {
      nodeId: 'a',
      checks: [{ id: 'c', title: '关键路径', status: 'passed', evidence: '已验证' }]
    })
  );
  const dirs = fs.readdirSync(path.join(DATA, 'runtime'));
  const dir = dirs
    .map((d) => path.join(DATA, 'runtime', d))
    .find((d) => JSON.parse(fs.readFileSync(path.join(d, 'owner.json'))).sid === 's');
  const mailbox = request('node.update', { nodeId: 'a', update: { status: 'done' } });
  fs.writeFileSync(path.join(dir, 'requests', `${mailbox.requestId}.json`), JSON.stringify(mailbox));
  service.scan();
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'responses', `${mailbox.requestId}.json`))).ok,
    true
  );
  assert.equal(service.snapshot('p', 's').graph.nodes[0].status, 'done');
  service.dispose();
  service = createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation, DATA, conversations, publish: () => {} });
  assert.equal(service.snapshot('p', 's').graph.nodes[0].checks[0].status, 'passed');
  assert.equal(service.snapshot('p', 's').storybook.shots[0].title, '开场');
  assert.deepEqual(send(initial), {
    protocol: 'fox-live/v1',
    requestId: initial.requestId,
    ok: true,
    revision: 1
  });
  conversations.get('p').get('s').archivedAt = 'now';
  assert.throws(() => service.snapshot('p', 's'), /归档/);
  console.log(
    'PASS: live protocol isolation, idempotency, conflicts, DAG rollback, monitoring, annotations, ack, QA, mailbox and restart'
  );
} finally {
  service?.dispose();
  fs.rmSync(DATA, { recursive: true, force: true });
}
