import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPtyBridge } from '../server/infrastructure/processes/pty-bridge.mjs';

function mockSsePair() {
  const req = new EventEmitter();
  req.socket = { setNoDelay() {} };
  const chunks = [];
  const res = {
    destroyed: false,
    writableEnded: false,
    writeHead() {},
    flushHeaders() {},
    write(chunk) { chunks.push(String(chunk)); },
    end() { this.writableEnded = true; },
  };
  return { req, res, chunks };
}

function parseSse(chunks) {
  const text = chunks.join('');
  const events = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7).trim();
      else if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (data) events.push({ event, data: JSON.parse(data) });
  }
  return events;
}

const bridge = createPtyBridge();
try {
  const { req, res, chunks } = mockSsePair();
  bridge.attach(req, res, 'p1');
  const meta = bridge.start('p1', {
    binary: '/bin/sh',
    args: ['-c', 'stty size; read line; printf "ECHO:%s\\n" "$line"'],
    cols: 100,
    rows: 28,
  });
  assert.equal(meta.alive, true);
  assert.equal(meta.cols, 100);
  assert.equal(meta.rows, 28);

  await new Promise(r => setTimeout(r, 150));
  assert.equal(bridge.write('p1', 'hello-fox\r'), true);

  // Wait for process exit
  const deadline = Date.now() + 5000;
  while (bridge.status('p1').alive && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(bridge.status('p1').alive, false);
  assert.equal(bridge.status('p1').exitCode, 0);

  const events = parseSse(chunks);
  const output = Buffer.concat(
    events.filter(e => e.event === 'data').map(e => Buffer.from(e.data.data, 'base64'))
  ).toString('utf8');
  assert.match(output, /28 100/, `expected PTY winsize in output, got: ${JSON.stringify(output)}`);
  assert.match(output, /ECHO:hello-fox/, `expected echoed line in output, got: ${JSON.stringify(output)}`);
  assert.ok(events.some(e => e.event === 'exit' && e.data.code === 0));
  req.emit('close');
  console.log('native-terminal.mjs passed');
} finally {
  bridge.dispose();
}
