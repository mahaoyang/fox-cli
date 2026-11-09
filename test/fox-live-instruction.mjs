import assert from 'node:assert/strict';
import { createLiveRoutes } from '../server/transport/live.mjs';

const route = createLiveRoutes({ execute: {
  context: (id, sid) => `protocol for ${id}/${sid}`,
  snapshot: (id, sid) => ({ id, sid, revision: 0 })
} });
async function get(query) {
  let result;
  await route({ req: { method: 'GET' }, res: {
    writeHead(status) { assert.equal(status, 200); },
    end(value) { result = JSON.parse(value); }
  }, url: new URL(`http://localhost/live?${query}`), id: 'p', action: 'live' });
  return result;
}
assert.deepEqual(await get('sessionId=s&instruction=1'), { instruction: 'protocol for p/s' });
assert.deepEqual(await get('sessionId=other&instruction=1'), { instruction: 'protocol for p/other' });
assert.deepEqual(await get('sessionId=s'), { id: 'p', sid: 's', revision: 0 });
console.log('PASS: manual instructions use the requested session and preserve snapshot reads');
