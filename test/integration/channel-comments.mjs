// Run with Python and uv available. Uses the bundled wheel and no YouTube account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const data = await mkdtemp(path.join(os.tmpdir(), 'fox-comments-integration-'));
const fixture = `
import json
import sys
import time
import requests
from channel_bridge import memory, youtube_api

if "memory" in sys.argv and "list" in sys.argv:
    memory.add_channel("local", "Test channel", youtube_channel_id="UCowner")
    for i in range(3):
        memory.add_episode("local", f"video-{i}", youtube_video_id=f"video{i}", published_at="2026-01-01")

memory.get_channel = lambda *args, **kwargs: {
    "id": "local", "youtube_channel_id": "UCowner", "connection_revision": 0,
}
youtube_api.get_access_token = lambda *args, **kwargs: "offline-test-token"

def response(url, status, data):
    result = requests.Response()
    result.url = url
    result.status_code = status
    result._content = json.dumps(data).encode()
    return result

def get(url, *, params, headers, **kwargs):
    assert headers["Authorization"] == "Bearer offline-test-token"
    resource = url.rsplit("/", 1)[-1]
    if resource == "videos":
        return response(url, 200, {"items": [{"id": params["id"], "snippet": {"channelId": "UCowner"}}]})
    if resource == "commentThreads" and params["videoId"] == "closed":
        return response(url, 403, {"error": {"errors": [{"reason": "commentsDisabled"}]}})
    if resource == "commentThreads":
        return response(url, 200, {"items": [{"snippet": {
            "topLevelComment": {"id": "parent", "snippet": {"textDisplay": "first"}},
            "canReply": True,
        }}]})
    if resource == "channels":
        return response(url, 200, {"items": [{"id": "UCowner"}]})
    if resource == "comments" and "id" in params:
        return response(url, 200, {"items": [{"id": params["id"], "snippet": {"channelId": "UCowner"}}]})
    if resource == "comments":
        return response(url, 200, {"items": []})
    raise AssertionError(url)

def post(url, *, json, **kwargs):
    text = json["snippet"]["textOriginal"]
    if text == "permissions":
        return response(url, 403, {"error": {"errors": [{"reason": "insufficientPermissions"}]}})
    if text == "timeout":
        time.sleep(0.5)
        raise requests.Timeout()
    return response(url, 200, {"id": "reply", "snippet": {"textDisplay": text}})

requests.get = get
requests.post = post
`;

let server;
try {
  await writeFile(path.join(data, 'sitecustomize.py'), fixture);
  server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', FOX_DATA_DIR: data,
      CHANNEL_BRIDGE_DATA_DIR: path.join(data, 'channel-data'), PYTHONPATH: data, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1] + '/api/channels/local';
  const thread = base + '/comments/parent/replies';
  const reply = text => fetch(thread, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
  });
  const recent = await (await fetch(base + '/episodes?limit=2')).json();
  const older = await (await fetch(base + '/episodes?limit=2&offset=2')).json();
  assert.deepEqual([...recent, ...older].map(item => item.youtube_video_id), ['video2', 'video1', 'video0']);
  const page = await (await fetch(base + '/videos/video/comments?pageSize=12&order=relevance')).json();
  assert.ok(page.comments, JSON.stringify(page));
  assert.equal(page.comments[0].id, 'parent');
  assert.equal(page.page_size, 12);
  assert.equal(page.order, 'relevance');
  assert.equal((await fetch(thread + '?order=time')).status, 400);
  assert.equal((await fetch(thread + '?pageSize=0')).status, 400);
  const closed = await (await fetch(base + '/videos/closed/comments')).json();
  assert.match(closed.error, /关闭评论/);
  const permissions = await reply('permissions');
  assert.equal(permissions.status, 400);
  assert.equal((await permissions.json()).code, 'AUTH_REQUIRED');

  const concurrent = await Promise.all([reply('timeout'), reply('timeout')]);
  const codes = await Promise.all(concurrent.map(async response => (await response.json()).code));
  assert.deepEqual(codes.sort(), ['REPLY_PENDING', 'REPLY_UNCONFIRMED']);
  assert.equal((await (await reply('timeout')).json()).code, 'REPLY_UNCONFIRMED');

  assert.equal((await fetch(thread + '?pageToken=older')).ok, true);
  assert.equal((await (await reply('timeout')).json()).code, 'REPLY_UNCONFIRMED');
  assert.equal((await fetch(thread)).ok, true);
  assert.equal((await (await reply('confirmed retry')).json()).text, 'confirmed retry');
  console.log('PASS HTTP → Fox channel bridge → bundled wheel: comments, OAuth, closed comments, concurrent writes and uncertain-write reconciliation');
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, 'exit');
  }
  await rm(data, { recursive: true, force: true });
}
