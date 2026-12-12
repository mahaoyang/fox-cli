import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createHttpDrain } from '../server/transport/http-drain.mjs';

const started = Promise.withResolvers(), writing = Promise.withResolvers();
let saved = false, drained = false, events;
const drain = createHttpDrain(async (req, res) => {
  if (req.url === '/events') {
    events = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('event: ready\ndata: true\n\n');
    return;
  }
  // The handler may keep writing after the client disconnects.
  started.resolve();
  await writing.promise;
  saved = true;
  res.end();
});
const server = http.createServer(drain.handle);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const stream = await fetch(base + '/events');
const client = http.request(base + '/write', { method: 'POST' });
client.on('error', () => {});
client.end();
await started.promise;
client.destroy();
const closing = drain.close(server, () => events.end()).then(() => { drained = true; });
assert.match(await stream.text(), /ready/);
assert.equal(drained, false);
writing.resolve();
await closing;
assert.equal(saved, true);
console.log('PASS: shutdown closes SSE and waits for a mutation even after its client disconnects');
