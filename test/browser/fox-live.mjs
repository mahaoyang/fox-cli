import { createEventPackets } from '../../server/transport/event-packet.mjs';
import { readLiveObservation } from '../../server/infrastructure/files/live-observation.mjs';
import { createLiveStore, liveRequestDigest } from '../../server/infrastructure/persistence/live.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createLiveService } from '../../server/application/live/service.mjs';
import { createLiveRoutes } from '../../server/transport/live.mjs';
import { createHttpHandler } from '../../server/transport/index.mjs';
import { createEventPublisher } from '../../server/infrastructure/events/hub.mjs';
import { createEventStreams } from '../../server/transport/events.mjs';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-live-ui-'));
const streams = new Map(), eventPackets = createEventPackets(),
  publish = createEventPublisher({ streams, eventPackets });
const live = createLiveService({ createLiveStore, liveRequestDigest, readLiveObservation,
  DATA,
  conversations: new Map([['p', new Map([['s', {}]])]]),
  publish,
  deliver: async () => 'delivered',
  intervalMs: 50
});
const server = http.createServer(
  createHttpHandler({
    ROOT: process.cwd(),
    componentProfileRoutes: [createLiveRoutes({ execute: live })],
    queries: { profile: () => ({ id: 'p' }), ready: () => ({}) },
    eventStreams: createEventStreams({
      streams, eventPackets,
      runtimeResources: { attached() {}, detached() {} },
      exists: () => true
    })
  })
);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/fixture', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<html><head><link rel="stylesheet" href="/ui/index.css"></head><body><button id="flow-toggle">框图</button><div class="chat-body" style="--chat-indent:510px;height:850px;position:relative"><div class="workspace-bento"><template data-component-slot="workspace-panels"></template></div><textarea id="prompt-input"></textarea></div><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script></body></html>'
    })
  );
  await page.goto(base + '/fixture');
  await page.evaluate(async () => {
    const { createFlowPanel } = await import('/components/session-panels/flow-panel.js');
    window.panel = createFlowPanel({ selected: () => ({ id: 'p', sessionId: 's' }) });
    panel.sync('p:s', []);
    const { connectProfileEvents } = await import('/core/profile-events.js');
    const { on, source } = connectProfileEvents('p', () => true);
    window.events = source;
    on('ready', () => document.dispatchEvent(new Event('fox-live-reconnect')));
    on('fox-live', payload => document.dispatchEvent(new CustomEvent('fox-live', { detail: { id: 'p', ...payload } })));
  });
  let count = 0;
  const send = (type, payload) =>
    live.request('p', 's', {
      protocol: 'fox-live/v1',
      requestId: `ui-${++count}`,
      baseRevision: live.snapshot('p', 's').revision,
      type,
      payload
    });
  const graph = {
    nodes: [
      {
        id: 'a',
        title: '构建',
        plan: { goal: '生成产物', acceptance: '检查产物' },
        checks: [{ id: 'c', title: '产物检查' }]
      }
    ]
  };
  assert.equal(send('flow.replace', { graph }).ok, true);
  // Re-fetch also covers reconnect snapshots if the first SSE arrived before subscription.
  await page.evaluate(() => document.dispatchEvent(new Event('fox-live-reconnect')));
  await page.locator('#flow-toggle').click();
  await page.locator('.flow-card summary').click();
  await page.getByText('完成标准：检查产物', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-view]').count(), 0);
  assert.equal(await page.locator('[data-auto]').count(), 0);
  const progress = path.join(DATA, 'build.json');
  send('watch.create', { watchId: 'build', nodeId: 'a', source: { kind: 'json-file', path: progress } });
  fs.writeFileSync(progress, JSON.stringify({ status: 'running', progress: 62, message: '正在构建' }));
  await page.waitForFunction(() =>
    document.querySelector('.flow-card summary small')?.textContent.includes('62%')
  );
  await page.getByRole('button', { name: '批注', exact: true }).click();
  await page.getByLabel('批注修改要求').fill('改为生产构建');
  await page.getByLabel('批注修改要求').blur();
  await page.locator('.flow-cite-editor').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('button', { name: '发送调整', exact: true }).count(), 0);
  // Exercise live delivery independently of the composer submission UI.
  const response = await page.request.post(`${base}/api/instances/p/live?sessionId=s`, {
    data: { annotation: { nodeId: 'a', instruction: '改为生产构建' } }
  });
  assert.equal(response.ok(), true);
  await page.getByText(/调整 #1 · 已投递/).waitFor();
  send('events.ack', { throughSeq: 1 });
  await page.getByText(/调整 #1 · AI 已确认处理/).waitFor();
  send('check.update', {
    nodeId: 'a',
    checks: [{ id: 'c', title: '产物检查', status: 'failed', evidence: '缺少文件' }]
  });
  await page.waitForTimeout(500);
  assert.equal(await page.getByText('未通过 · 产物检查：缺少文件', { exact: true }).count(), 0);
  assert.match(await page.locator('.flow-card summary').textContent(), /进行中.*62%/);
  assert.doesNotMatch(await page.locator('.flow-card').textContent(), /待检查|待验证|未验证|尚未记录检查|检查：|1 未通过/);
  await page.getByText('完成标准：检查产物', { exact: true }).waitFor();
  send('flow.patch', {
    nodes: [{ id: 'fix', title: '补齐文件' }],
    edges: [{ from: 'a', to: 'fix' }],
    reason: 'QA 返工'
  });
  await page.waitForFunction(() => document.querySelectorAll('.flow-card').length === 2);

  assert.deepEqual(errors, []);
  console.log(
    'PASS browser: live planning, file progress, SSE, annotation delivery and ack, QA evidence and rework graph'
  );
} finally {
  await browser?.close();
  live.dispose();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(DATA, { recursive: true, force: true });
}
