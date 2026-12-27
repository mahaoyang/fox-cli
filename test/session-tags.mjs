import assert from 'node:assert/strict';
import { createSessionTags } from '../server/application/sessions/session-tags.mjs';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createExpertSessions } from '../server/application/sessions/expert-sessions.mjs';
import { createExpertJobs } from '../server/application/tasks/expert-jobs.mjs';
import { createExpertBridge } from '../server/application/tasks/expert-bridge.mjs';

const main = { sessionId: 'manager', mainBot: true, trustAllTools: true };
const worker = { sessionId: 'worker', title: '开发', handoffGroup: 'group', trustAllTools: true };
const linked = { ...worker, sessionId: 'linked', handoffBackground: true };
const archived = { sessionId: 'archive', archivedAt: '2026' };
const hidden = { sessionId: 'hidden', trustAllTools: false };
const conversations = new Map([['a', new Map([main, worker, archived, hidden].map(row => [row.sessionId, row]))], ['b', new Map([['linked', linked]])]]);
const instances = new Map(['a', 'b'].map(id => [id, { id, name: id }]));
const lifecycle = createSessionOperations({ validate() {} });
let fail = false, active = false;
const changes = [];
const sessionTags = createSessionTags({
  instances, conversations, lifecycle, catalog: { tags: [], revision: 0 },
  async saveConversations() {
    assert(!active);
    active = true;
    await new Promise(resolve => setTimeout(resolve, 5));
    active = false;
    if (fail) throw new Error('disk');
  },
  publish: value => changes.push(value),
});
const sessions = createExpertSessions({ instances, conversations, lifecycle, sessionTags });
const jobs = createExpertJobs({ sessions, lifecycle, conversations, sessionTags, runner: { list: () => [] } });
const bridge = createExpertBridge({ sessions, jobs, cancellingPrompts: new Set(), promptKey: () => 'a' });
const open = () => bridge.open(instances.get('a'), main, 't', { nativeExpertTool: true });
const call = input => bridge.call('a', main.sessionId, input, new AbortController().signal);
const turn = await open();
const user = input => sessionTags.execute({ profileId: 'a', sessionId: 'worker', ...input });
const [{ tagId: a }, { tagId: b }] = await Promise.all([
  user({ action: 'tagCreate', text: 'AI' }),
  call({ action: 'tagCreate', text: '工程', expertIds: ['self', 'a/worker'] }),
]);
assert.deepEqual(changes.map(item => item.revision), [1, 2]);
assert.deepEqual(worker.tagIds, [a, b]);
assert.deepEqual(linked.tagIds, worker.tagIds);
assert.equal(changes[1].tags[1].count, 2);
assert.deepEqual((await call({ action: 'describe', expertId: 'self' })).tags, ['工程']);
assert.deepEqual((await call({ action: 'list' }))[0].tags, ['AI', '工程']);
assert(!('assignments' in await call({ action: 'tags' })));
await assert.rejects(user({ action: 'tagCreate', text: ' ａｉ ' }), /同名/);
await assert.rejects(user({ action: 'tagCreate', text: 'a\nb' }), /换行/);
await assert.rejects(call({ action: 'tagAdd', tagId: a, expertIds: ['self', 'a/hidden'] }), /审核/);
assert.deepEqual(main.tagIds, [b]);
await assert.rejects(jobs.command('a', main, { action: 'tagDelete', tagId: a, revision: 2 }), /当前轮/);
assert.equal((await user({ action: 'tagAdd', tagId: a })).revision, 2, 'duplicate switch emits no write');
await assert.rejects(user({ action: 'tagMerge', tagId: a, targetId: a, revision: 2 }), /不同/);
const renamed = await call({ action: 'tagRename', tagId: a, text: '开发', revision: 2 });
assert.equal(renamed.tags[0].id, a);
await assert.rejects(user({ action: 'tagDelete', tagId: a, revision: 2 }), /变化/);
archived.tagIds = [a];
const merge = { action: 'tagMerge', tagId: a, targetId: b, revision: 3 };
fail = true;
await assert.rejects(call(merge), /disk/);
assert.deepEqual(worker.tagIds, [a, b]);
assert.equal((await call({ action: 'tags' })).revision, 3);
fail = false;
const merged = await call(merge);
assert.equal(merged.tags[0].count, 3);
for (const entry of [worker, linked, archived, main]) assert.deepEqual(entry.tagIds, [b]);
await assert.rejects(user({ action: 'tagAdd', tagId: a }), /不存在/);
turn.dispose(true);
const again = await open();
assert(again.text.includes('"tags":["工程"]'));
const pending = user({ action: 'tagRemove', tagId: b });
const expired = call({ action: 'tagDelete', tagId: b, revision: 5 });
again.dispose(true);
await pending;
await assert.rejects(expired, /失效/);
assert.deepEqual(linked.tagIds, []);
await user({ action: 'tagDelete', tagId: b, revision: 5 });
assert.deepEqual(sessionTags.snapshot().tags, []);
assert.deepEqual(archived.tagIds, []);
assert.deepEqual(main.tagIds, []);
console.log('PASS: serialized tags, expert scope, linked sessions, conflicts, rollback, merge and deletion');
