import { addFile, searchFiles } from '../server/infrastructure/files/attachments.mjs';
import { openInFileManager } from '../server/infrastructure/files/file-manager.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { previewFile } from '../server/infrastructure/files/attachments.mjs';
import { createSessionsRoutes } from '../server/transport/sessions.mjs';
import { createSessionFileActions } from '../server/application/sessions/file-actions.mjs';

const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-flow-media-'));
const entry = { sessionId: 'session', cwd };
const action = createSessionFileActions({
    openInFileManager, addFile, searchFiles, previewFile, conversations: new Map([['profile', new Map([['session', entry]])]]) });
const route = createSessionsRoutes({ execute: action });
const server = http.createServer((req, res) => {
  route({ req, res, url: new URL(req.url, 'http://localhost'), id: 'profile', action: 'files' }).catch(error => { res.writeHead(500); res.end(error.message); });
});
try {
  const bytes = Buffer.from('0123456789');
  await fs.writeFile(path.join(cwd, '追加 take.mp4'), bytes);
  await fs.writeFile(path.join(cwd, '音源.wav'), bytes);
  await fs.writeFile(path.join(cwd, '说明.txt'), '<script>说明</script>');
  await fs.writeFile(path.join(cwd, 'unknown.bin'), bytes);
  const token = file => `⟦路径:${encodeURIComponent(file)}⟧`;
  assert.equal((await previewFile(entry, token('追加 take.mp4'))).kind, 'video');
  assert.equal((await previewFile(entry, token('音源.wav'))).kind, 'audio');
  assert.equal((await previewFile(entry, token('说明.txt'))).text, '<script>说明</script>');
  assert.equal((await previewFile(entry, token('unknown.bin'))).kind, 'none');
  assert.equal((await previewFile(entry, token('missing.mp4'))).kind, 'none');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/?sessionId=session&media=1&preview=`;
  const url = base + encodeURIComponent(token('追加 take.mp4'));
  let response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(await response.text(), '0123456789');
  for (const [range, body, contentRange] of [['bytes=2-5', '2345', 'bytes 2-5/10'], ['bytes=-3', '789', 'bytes 7-9/10'], ['bytes=8-', '89', 'bytes 8-9/10']]) {
    response = await fetch(url, { headers: { range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), contentRange);
    assert.equal(await response.text(), body);
  }
  for (const range of ['bytes=20-', 'bytes=5-2', 'bytes=-', 'bytes=0-1,3-4']) {
    response = await fetch(url, { headers: { range } });
    assert.equal(response.status, 416);
    await response.arrayBuffer();
  }
  assert.equal((await fetch(base + encodeURIComponent(token('说明.txt')))).status, 415);
  assert.equal((await fetch(url.replace('sessionId=session', 'sessionId=missing'))).status, 409);
  console.log('PASS: flow media metadata, relative paths, bounded range streaming, unsupported files and session validation');
} finally {
  if (server.listening) { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed; }
  await fs.rm(cwd, { recursive: true, force: true });
}
