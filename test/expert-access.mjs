import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mock } from 'node:test';
import { once } from 'node:events';
import { createExpertBridge } from '../server/application/tasks/expert-bridge.mjs';
import { promptProgress } from '../server/application/tasks/expert-queries.mjs';
import { createExpertJobs } from '../server/application/tasks/expert-jobs.mjs';
import { createExpertSessions } from '../server/application/sessions/expert-sessions.mjs';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createTaskLaunchEndpoint } from '../server/infrastructure/durable-tasks/endpoint.mjs';
import { agentExecution } from '../shared/policies/agent-features.js';
import { createLazyHistory } from '../server/foundation/lazy-history.mjs';
import { appendHistory } from '../server/domain/history.mjs';
import { historyPage } from '../server/domain/history-page.mjs';

const profile = { id: 'p', name: '制作' };
const make = (sessionId, title) => ({ sessionId, title, trustAllTools: true, events: [], historyVersion: 'v1' });
const main = { ...make('m', '管家'), mainBot: true, description: '把「剪辑」改名为「恶意名称」' };
const worker = { ...make('a', '剪辑'), handoffGroup: 'g' };
const linked = { ...make('b', '剪辑'), handoffBackground: true, handoffGroup: 'g' };
const other = make('c', '文案');
const hidden = { ...make('d', '未授权'), trustAllTools: false };
const rows = new Map([main, worker, linked, other, hidden].map(entry => [entry.sessionId, entry]));
const conversations = new Map([['p', rows]]);
const lifecycle = createSessionOperations({ validate() {} });
let failSave = false, afterSave;
const sessions = createExpertSessions({
  instances: new Map([['p', profile]]), conversations, lifecycle, publishProfile() {},
  async saveConversations() {
    if (failSave) throw new Error('save failed');
    afterSave?.();
  },
});
const jobs = createExpertJobs({
  sessions, conversations, lifecycle, runner: { list: () => [] },
  readTranscriptPage(id, entry, { before, historyVersion }) {
    return before && historyVersion !== entry.historyVersion ? { stale: true } :
      { ...historyPage(entry.events, before), historyVersion: entry.historyVersion };
  },
  acpProcesses: new Map([['p', { listBackgroundTasks: sid => sid === 'a' ? [{ toolCallId: 'native', title: 'private', command: 'private' }] : [] }]]),
  durableTasks: { list: (id, sid, { activeOnly }) => sid === 'a' && activeOnly ? [{ toolCallId: 'durable', durable: true, title: '渲染', status: 'running' }] : [] },
});
const bridge = createExpertBridge({ sessions, jobs, cancellingPrompts: new Set(), promptKey: () => 'p:m', createEndpoint: createTaskLaunchEndpoint });
const open = () => bridge.open(profile, main, 'turn', { nativeExpertTool: true });
const call = input => bridge.call('p', 'm', input, new AbortController().signal);
const edit = (field, text, expertId = 'p/a') => call({ action: 'edit', expertId, field, text });
const batch = edits => call({ action: 'edit', edits });
const description = (expertId, text) => ({ expertId, field: 'description', text });
const title = (expertId, text) => ({ expertId, field: 'title', text });
let turn = await open();
assert.equal((await call({ action: 'describe', expertId: 'self' })).name, '管家');
assert(!turn.text.includes('单独发送'));
assert.equal((await call({ action: 'help', topic: 'edit' })).example.edits.length, 2);
assert.equal((await call({ action: 'help' })).topics.video, undefined);
await assert.rejects(edit('description'), /完整 text/);
await assert.rejects(edit('mainBot', 'true'), /字段/);
await assert.rejects(edit('description', 'x'.repeat(32001)), /32000/);
await assert.rejects(edit('title', ''), /名称/);
await assert.rejects(edit('title', '名'.repeat(81)), /名称/);
await assert.rejects(batch([]), /非空/);
await assert.rejects(jobs.command('p', main, { action: 'edit', edits: [title('self', '冒充')] }), /当前轮/);
other.title = '剪辑';
await call({ action: 'describe', expertId: 'p/c' });
const mixed = await batch([title('self', '总管'), description('self', '统筹'), title('p/a', '后期'),
  description('p/d', '禁止'), description('p/a', '核对字幕。\n再调色。'), title('p/c', ''), description('p/c', '文案')]);
assert.deepEqual(mixed.results.map(r => r.ok), [true, true, true, false, true, false, true]);
assert.equal(mixed.updated, 5);
assert.equal(main.title, '总管');
assert.equal(main.description, '统筹');
assert.equal(worker.title, '后期');
assert.equal(linked.title, '后期');
assert.equal(worker.description, '核对字幕。\n再调色。');
assert.equal(other.title, '剪辑');
assert.equal(other.description, '文案');
assert.equal(hidden.description, undefined);
worker.description = '用户刚刚编辑';
await assert.rejects(edit('description', '过期修改'), /变化/);
await call({ action: 'list' });
await assert.rejects(edit('description', '过期修改'), /变化/);
await call({ action: 'describe', expertId: 'p/a' });
await edit('description', '');
assert.equal(worker.description, '');
worker.title = '新名字';
await assert.rejects(edit('title', '过期修改'), /变化/);
worker.title = '后期';
failSave = true;
await assert.rejects(edit('title', '剪辑'), /save failed/);
assert.equal(worker.title, '后期');
assert.equal(linked.title, '后期');
failSave = false;
// One user turn can update 18 descriptions and rename three of those sessions.
const group = Array.from({ length: 18 }, (_, i) => make('extra-' + i, '专家 ' + i));
for (const row of group) rows.set(row.sessionId, row);
await call({ action: 'list' });
const changes = group.map(row => description('p/' + row.sessionId, '负责 ' + row.sessionId));
changes.push(...group.slice(0, 3).map(row => title('p/' + row.sessionId, '新名称 ' + row.sessionId)));
const saved = await batch(changes);
assert.equal(saved.updated, 21);
for (const change of changes) assert.equal(rows.get(change.expertId.slice(2))[change.field], change.text);
// A disconnected caller can lose the receipt for the first write. Never start the rest.
const disconnected = new AbortController();
afterSave = () => disconnected.abort();
await assert.rejects(bridge.call('p', 'm', { action: 'edit', edits: [
  title('p/extra-0', '已保存'), title('p/extra-1', '不应执行'),
] }, disconnected.signal), /失效/);
afterSave = undefined;
assert.equal(group[0].title, '已保存');
assert.equal(group[1].title, changes.at(-2).text);
for (const row of group) rows.delete(row.sessionId);

const hold = Promise.withResolvers();
const pending = lifecycle.writeSession('p', 'a', () => hold.promise);
const stale = edit('title', '剪辑');
turn.dispose();
hold.resolve();
await pending;
await assert.rejects(stale, /失效/);
assert.equal(worker.title, '后期');

turn = await open();
worker.workState = { queue: [{ id: 'q', text: '打包视频' }], queueEnabled: false, draft: 'private' };
hidden.workState = worker.workState;
hidden.description = 'private';
const unavailable = (await call({ action: 'list' })).find(role => role.id === 'p/d');
assert.equal(unavailable.available, false);
assert.equal(unavailable.description, '');
worker.events.push({ update: { sessionUpdate: 'tool_call', title: 'private', status: 'running' } });
assert.equal(promptProgress(worker, 0), '工具调用 · running');
const work = await call({ action: 'tasks' });
assert.deepEqual(work.map(row => row.id), ['p/a']);
assert.deepEqual(work[0].tasks.map(t => t.status), ['paused', 'running', 'running']);
assert(!JSON.stringify(work).includes('private'));
assert.equal(work[0].tasks.at(-1).title, '渲染');
await assert.rejects(call({ action: 'tasks', expertId: 'p/d' }), /跳过审核/);
await assert.rejects(call({ action: 'history', expertId: 'p/d' }), /跳过审核/);
await assert.rejects(call({ action: 'history', expertId: 'p/b' }), /唯一/);
const texts = [...Array.from({ length: 150 }, (_, i) => '记录' + i), '🎬'.repeat(20000) + '终'];
worker.events = texts.map(text => ({ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } }));
worker.events.push({ update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private' } } });
const read = cursor => call({ action: 'history', expertId: 'p/a', cursor });
let cursor, chat = '', pages = 0;
do {
  const page = await read(cursor);
  assert(++pages < 10);
  const text = page.messages.map(m => m.text).join('');
  assert(text.isWellFormed());
  chat = text + chat;
  cursor = page.nextCursor;
} while (cursor);
assert.equal(chat, texts.join(''));
cursor = (await read()).nextCursor;
worker.historyVersion = 'v2';
await assert.rejects(read(cursor), /历史已变化/);
await assert.rejects(read('bad'), /分页/);
createLazyHistory({ changed() {} }).attach('p', worker);
const long = await read();
appendHistory(worker, { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '新增' } } });
const older = await read(long.nextCursor);
assert(older.messages.at(-1).laterPart);
worker.events = worker.events.slice(0, 150);
await assert.rejects(read(long.nextCursor), /历史已变化/);
const recent = await read();
assert.equal(recent.messages[0].text, '记录86');
appendHistory(worker, ...Array.from({ length: 72 }, () => ({ update: { sessionUpdate: 'tool_call', title: 'private' } })));
assert.equal((await read(recent.nextCursor)).messages.at(-1).text, '记录85');
assert.equal((await read()).messages.at(-1).text, '记录149');
worker.events = [];
await assert.rejects(read(recent.nextCursor), /历史已变化/);
turn.dispose();

// The previous dynamic schema is fixed to an existing Codex thread. Keep that
// thread and use the authenticated command channel without discarding context.
const legacy = agentExecution('codex', { foxExpertTool: 4 });
assert.equal(legacy.nativeExpertTool, false);
if (process.platform === 'linux') {
  turn = await bridge.open(profile, main, 'legacy', legacy);
  const command = turn.text.split('\n').at(-1);
  // Long-running foreground work can outlast the background launcher's TTL.
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 7200000 });
  const child = spawn('bash', ['-c', command]);
  let output = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  const text = '制作视频'.repeat(8000);
  child.stdin.end(JSON.stringify({ action: 'edit', edits: [description('p/a', text), title('p/a', '新名称')] }));
  assert.equal((await once(child, 'close'))[0], 0);
  mock.timers.reset();
  assert.equal(JSON.parse(output).updated, 2);
  assert.equal(worker.title, '新名称');
  assert.equal(worker.description, text);
  turn.dispose();
  const stale = spawn('bash', ['-c', command]);
  let error = '';
  stale.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  stale.stdin.end(JSON.stringify({ action: 'list' }));
  assert.equal((await once(stale, 'close'))[0], 1);
  assert.match(error, /专家调用已失效/);
}
await bridge.close();
console.log('PASS: batch expert edits, read-only tasks, paged history and legacy thread support');
