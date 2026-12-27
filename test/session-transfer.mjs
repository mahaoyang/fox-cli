import { clipboardImage } from './fixtures/clipboard-image.mjs';
import { readCompactedRollout } from '../server/infrastructure/providers/codex-rollout-transfer.mjs';
import { referencePathExists } from '../server/infrastructure/files/paths.mjs';
import { createTransferReferenceResolver } from '../server/application/sessions/transfer-references.mjs';
const transferReferences = createTransferReferenceResolver(referencePathExists);
import { createDurableTaskStore } from '../server/infrastructure/durable-tasks/store.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { addFile } from '../server/infrastructure/files/attachments.mjs';
import { moveTransferFiles, createTransferContextPlanner } from '../server/application/sessions/transfer-files.mjs';
import { handoffPromptBlocks } from '../server/application/sessions/handoff.mjs';
import { buildTransferContext } from '../server/application/sessions/transfer-context.mjs';
import { migrateLinkedSessions } from '../server/domain/conversation-draft.mjs';
const continuationContext = entry => buildTransferContext(entry).context;
const transferContextPlan = createTransferContextPlanner({ transferReferences, readCompactedRollout });
const transferContext = async (entry, home, provider) => (await transferContextPlan(entry, home, provider)).context;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-transfer-'));
let child, durableStore;
const owners = [];
try {
  const older = { title: 'old', handoffGroup: 'legacy', handoffBackground: true, workState: { draft: 'older branch', queue: ['local'] } };
  const visible = { title: 'current', handoffGroup: 'legacy', workState: { draft: 'current branch' } };
  const legacy = new Map([['a', new Map([['one', older]])], ['b', new Map([['two', visible]])]]);
  assert.equal(migrateLinkedSessions(legacy), true);
  assert.equal(older.title, visible.title);
  assert.equal(older.workState.draft, 'current branch\n\nolder branch');
  assert.equal(visible.workState.draft, older.workState.draft);
  assert.deepEqual(older.workState.queue, ['local']);
  assert.equal(migrateLinkedSessions(legacy), false);
  const home = path.join(root, 'source');
  const cwd = path.join(home, 'cwd'); await fs.mkdir(cwd, { recursive: true });
  await fs.writeFile(path.join(cwd, 'hello.txt'), 'hello');
  await fs.symlink(root, path.join(cwd, 'escape'));
  const entry = { sessionId: 'old', cwd, events: [{ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'remember this' } } }] };
  const upload = await addFile(entry, home, { name: 'test.txt', data: Buffer.from('upload').toString('base64') });
  const local = await addFile(entry, home, { path: 'hello.txt' });
  assert.match(continuationContext(entry), /remember this/);
  const event = text => ({ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } });
  const compactEvent = { update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'summarization_completed', conversationSummary: 'portable summary' } } } };
  const compacted = { events: [event('obsolete dialogue'), compactEvent, event('recent dialogue')] };
  const bounded = continuationContext(compacted);
  assert.match(bounded, /portable summary/); assert.match(bounded, /recent dialogue/); assert.doesNotMatch(bounded, /obsolete dialogue/);
  assert.ok(continuationContext({ events: Array.from({length:100}, (_, i) => event(i + 'x'.repeat(9000))) }).length <= 24000);
  assert.equal(await transferContext(compacted, home, 'kiro'), bounded);
  const nativeDir = path.join(home, '.codex', 'sessions', '2026'); await fs.mkdir(nativeDir, {recursive:true});
  const nativeFile = path.join(nativeDir, 'rollout-native.jsonl');
  const record = (role, text) => ({type:'response_item', payload:{type:'message',role,content:[{type:'input_text',text}]}});
  await fs.writeFile(nativeFile, [record('user','obsolete'), {type:'compacted',payload:{message:'native summary'}}, record('user','newest')].map(JSON.stringify).join('\n'));
  const nativeContext = await transferContext({sessionId:'native',events:[]},home,'codex');
  assert.match(nativeContext,/native summary/); assert.match(nativeContext,/newest/); assert.doesNotMatch(nativeContext,/obsolete/);
  await fs.writeFile(nativeFile, [{type:'compacted',payload:{message:'',replacement_history:[{type:'compaction',encrypted_content:'secret'}]}}, record('user','newest')].map(JSON.stringify).join('\n'));
  const encrypted = await transferContext({sessionId:'native',events:[]},home,'codex');
  assert.match(encrypted,/不可迁移/); assert.doesNotMatch(encrypted,/secret/);

  const giantSummary='最近 compact 中文😀\n'.repeat(10000);
  await fs.writeFile(nativeFile,[{type:'compacted',payload:{message:giantSummary}},...Array.from({length:30},(_,i)=>record(i%2?'assistant':'user','recent-'+i))].map(JSON.stringify).join('\n'));
  const nativePlan=await transferContextPlan({sessionId:'native',events:[]},home,'codex');
  assert.ok(Buffer.byteLength(nativePlan.context)<=24000);assert.equal(nativePlan.info.truncated,true);assert.equal(nativePlan.seed.summary,giantSummary);assert.equal(nativePlan.info.recentMessages,16);assert.match(nativePlan.context,/recent-29/);
  const aligned=await transferContextPlan({sessionId:'native',events:[event('obsolete before latest compact'),{update:{sessionUpdate:'session_info_update',_meta:{fox:{kind:'summarization_completed'}}}},event('complete user wording before ⟦a.txt⟧ and between ⟦b.txt⟧ and after')]},home,'codex');
  assert.match(aligned.context,/complete user wording before a.txt and between b.txt and after/);assert.doesNotMatch(aligned.context,/obsolete before latest compact|recent-29/);
  const uploadInode = (await fs.stat(entry.files[upload.token].path)).ino;
  const moved = await moveTransferFiles(entry, home);
  const files = await moved.finalize('moved');
  assert.equal((await fs.stat(files[upload.token].path)).ino, uploadInode);
  assert.equal(await fs.readFile(files[upload.token].path, 'utf8'), 'upload');
  assert.equal(files[local.token],undefined);
  assert.equal(local.token,`⟦路径:${encodeURIComponent(path.join(cwd,'hello.txt'))}⟧`);
  assert.equal(await fs.readFile(path.join(cwd,'hello.txt'),'utf8'),'hello');
  assert.ok((await fs.lstat(path.join(cwd, 'escape'))).isSymbolicLink());
  await moved.rollback();
  assert.equal((await fs.stat(entry.files[upload.token].path)).ino, uploadInode);
  const data = path.join(root, 'data');
  async function startServer() {
    child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', HOST: '127.0.0.1', PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stderr.on('data', chunk => errors += chunk);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('server startup timeout ' + errors)), 15000);
      child.stdout.on('data', chunk => { output += chunk; const match = output.match(/FOX_READY:(\d+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
      child.once('exit', () => { clearTimeout(timeout); reject(new Error(errors)); });
    });
  }
  let port = await startServer();
  const api = async (url, body, method = 'POST') => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await res.json(); assert.ok(res.ok, JSON.stringify(value)); return value;
  };
  const a = (await api('/api/instances', { name: 'A', provider: 'kiro', simulation: true })).instance;
  const b = (await api('/api/instances', { name: 'B', provider: 'codex', simulation: true })).instance;
  const session = await api(`/api/instances/${a.id}/sessions`, {});
  await fs.writeFile(path.join(session.entry.cwd, 'project.txt'), 'project data');
  await api(`/api/instances/${a.id}/queue`, { sessionId: session.sessionId, action: 'pause' });
  await api(`/api/instances/${a.id}/work-state`, { sessionId: session.sessionId, value: { draft: 'draft', queue: [{ id: 'q', text: 'next' }] } }, 'PATCH');
  const historyFile=await api(`/api/instances/${a.id}/files?sessionId=${encodeURIComponent(session.sessionId)}`,clipboardImage('history.png'));
  await api(`/api/instances/${a.id}/prompt`, { sessionId: session.sessionId, text: '迁移测试，请记住项目文件 '+historyFile.token });
  const { tagId } = await api('/api/session-tags', { action: 'tagCreate', text: '迁移', profileId: a.id, sessionId: session.sessionId });
  const transferred = await api(`/api/instances/${a.id}/transfer`, { sessionId: session.sessionId, targetId: b.id });
  const state = await api('/api/state', null, 'GET');
  assert.equal(state.instances.find(i => i.id === a.id).conversations.length, 0);
  const result = state.instances.find(i => i.id === b.id).conversations.find(e => e.sessionId === transferred.sessionId);
  assert.deepEqual(result.tagIds, [tagId]);
  assert.equal(result.cwd, session.entry.cwd, 'switching account keeps the shared session directory');
  assert.equal(result.workState.draft, 'draft'); assert.equal(result.workState.queue[0].text, 'next');
  assert.equal(await fs.readFile(path.join(result.cwd, 'project.txt'), 'utf8'), 'project data');
  const loaded = await api(`/api/instances/${b.id}/select-session`, { sessionId: transferred.sessionId, connect: true });
  assert.equal(loaded.sessionId, transferred.sessionId);
  assert.ok(loaded.continuation.includes(result.files[historyFile.token].path));
  assert.ok(!loaded.continuation.includes(clipboardImage('history.png').data));
  const historicUser=loaded.events.find(packet=>(packet.update||packet).sessionUpdate==='user_message_chunk');
  assert.ok(historicUser.historyText.includes(result.files[historyFile.token].path));
  assert.doesNotMatch(historicUser.historyText,/⟦/);
  assert.match(continuationContext(loaded), /迁移测试/);
  const readStored = () => { const db = new DatabaseSync(path.join(data, 'sessions.sqlite')); try { return db.prepare('SELECT metadata FROM conversations').all(); } finally { db.close(); } };
  const stored = readStored();
  assert.match(JSON.stringify(stored), /continuation/);
  await api(`/api/instances/${b.id}/queue`, { sessionId: transferred.sessionId, action: "pause" });
  await api(`/api/instances/${b.id}/prompt`, { sessionId: transferred.sessionId, text: '继续' });
  const bad = await fetch(`http://127.0.0.1:${port}/api/instances/${b.id}/transfer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: transferred.sessionId, targetId: 'missing' }) });
  assert.equal(bad.ok, false);
  assert.equal((await api('/api/state', null, 'GET')).instances.find(i => i.id === b.id).conversations.length, 1);
  // Continue on the target, modify current files/preferences, then migrate back.
  await fs.writeFile(path.join(result.cwd, 'project.txt'), 'latest work on B');
  await api(`/api/instances/${b.id}/work-state`, { sessionId: transferred.sessionId, value: { draft: 'latest B draft', threshold: 57, pendingModelOptions: {model:'foreign-pending',effortId:'foreign-depth',effort:'ultra'} } }, 'PATCH');
  await api(`/api/instances/${a.id}/session-defaults`, {settings:{reasoningEffort:'high'}}, 'PATCH');
  const beforeDefaults = (await api('/api/state', null, 'GET')).instances.map(item=>[item.id,item.settings]);
  const back = await api(`/api/instances/${b.id}/transfer`, {sessionId:transferred.sessionId,targetId:a.id});
  const after=(await api('/api/state',null,'GET')).instances;
  const returned=after.find(item=>item.id===a.id).conversations.find(entry=>entry.sessionId===back.sessionId);
  assert.equal(returned.settings.reasoningEffort,'high','return trip uses current target defaults');
  assert.equal(returned.settings.threshold,undefined);assert.equal(returned.workState.draft,'latest B draft');
  assert.equal(returned.workState.pendingModelOptions,null);assert.equal(returned.transferHops,2);
  assert.equal(await fs.readFile(path.join(returned.cwd,'project.txt'),'utf8'),'latest work on B');
  assert.equal(after.find(item=>item.id===b.id).conversations.length,0);
  assert.deepEqual(after.map(item=>[item.id,item.settings]),beforeDefaults,'neither migration changes account defaults');
  const returnLoaded=await api(`/api/instances/${a.id}/select-session`,{sessionId:back.sessionId,connect:false});
  assert.equal(returnLoaded.events.filter(packet=>(packet.update||packet).sessionUpdate==='user_message_chunk').length,2,'round trip copies original history once, including new B work');
  const savedAfter=readStored();
  const storedReturned=JSON.stringify(savedAfter);
  assert.match(storedReturned,/transferSeed/);
  // Clear uses the same retirement path, including the real live-resource guard.
  const sibling = await api(`/api/instances/${a.id}/sessions`, { cwd: returned.cwd });
  for (const sid of [back.sessionId, sibling.sessionId]) {
    await api(`/api/instances/${a.id}/session-title`, { sessionId: sid, title: 'same name' }, 'PATCH');
  }
  await api(`/api/instances/${a.id}/archive-session`, { sessionId: sibling.sessionId });
  await api(`/api/instances/${a.id}/history`, { sessionId: sibling.sessionId, keep: true }, 'PATCH');
  let currentId = back.sessionId;
  for (let i = 0; i < 3; i++) {
    const cleared = await api(`/api/instances/${a.id}/clear`, { sessionId: currentId });
    assert.notEqual(cleared.sessionId, currentId);
    assert.deepEqual(cleared.entry.tagIds, [tagId]);
    assert.equal(cleared.entry.title, 'same name');
    assert.equal(cleared.entry.cwd, returned.cwd);
    const active = (await api('/api/state', null, 'GET')).instances.find(item => item.id === a.id).conversations;
    assert.deepEqual(active.map(entry => entry.sessionId), [cleared.sessionId], 'repeated clear replaces rather than accumulates tabs');
    const history = await api(`/api/instances/${a.id}/history`, null, 'GET');
    assert.ok(history.sessions.some(entry => entry.sessionId === sibling.sessionId && entry.keep), 'same-name permanent history remains independent');
    currentId = cleared.sessionId;
  }
  const c = (await api('/api/instances', { name: 'C', provider: 'kiro', simulation: true })).instance;
  const handoff = (source, sid, target) => api(`/api/instances/${source.id}/transfer`, { sessionId: sid, targetId: target.id, mode: 'handoff' });
  const getSession = (profile, sid) => api(`/api/instances/${profile.id}/select-session`, { sessionId: sid, connect: false });
  const send = (profile, sid, text) => api(`/api/instances/${profile.id}/prompt`, { sessionId: sid, text });
  await api(`/api/instances/${a.id}/queue`, { sessionId: currentId, action: 'pause' });
  await api(`/api/instances/${a.id}/work-state`, { sessionId: currentId, value: { draft: 'keep A draft', annotations: [{ id: 'note', instruction: 'review this' }], queue: [{ id: 'keep', text: 'keep A queue' }] } }, 'PATCH');
  await send(a, currentId, 'A produced a first draft');
  await assert.rejects(
    () => api(`/api/instances/${a.id}/transfer`, { sessionId: currentId, targetId: b.id, mode: 'invalid' }),
    /会话切换模式无效/,
  );
  const review = await handoff(a, currentId, b);
  assert.deepEqual(review.profiles.map(profile => profile.id), [a.id, b.id]);
  assert.ok(review.profiles[1].conversations.some(entry => entry.sessionId === review.sessionId && entry.handoffGroup));
  assert.equal(review.profiles[0].conversations.find(entry => entry.sessionId === currentId).handoffBackground, true);
  assert.equal(review.profiles[1].conversations.find(entry => entry.sessionId === review.sessionId).handoffBackground, false);
  const bEntry = await getSession(b, review.sessionId);
  await api(`/api/instances/${b.id}/session-title`, { sessionId: review.sessionId, title: 'Shared review' }, 'PATCH');
  assert.equal((await getSession(a, currentId)).title, 'Shared review');
  assert.deepEqual(bEntry.tagIds, [tagId]);
  assert.equal(bEntry.cwd, returned.cwd);
  assert.equal(bEntry.workState.draft, 'keep A draft');
  assert.equal(bEntry.workState.annotations[0].instruction, 'review this');
  assert.equal(bEntry.workState.queue?.length || 0, 0);
  const editDraft = (profile, sessionId, draft) => api(`/api/instances/${profile.id}/work-state`, { sessionId, value: { draft } }, 'PATCH');
  await editDraft(b, review.sessionId, 'edited in B');
  assert.equal((await getSession(a, currentId)).workState.draft, 'edited in B');
  await editDraft(b, review.sessionId, '');
  assert.equal((await getSession(a, currentId)).workState.draft, '');
  const reviewContext = (await handoffPromptBlocks(bEntry, transferReferences))[0].text;
  assert.match(reviewContext, /A produced a first draft/);
  assert.match(reviewContext, new RegExp(`"provider":"${a.provider}"`));
  assert.doesNotMatch(reviewContext, /未取得可迁移的压缩摘要/);

  child.kill('SIGTERM');
  await once(child, 'exit');
  port = await startServer();
  assert.equal((await getSession(a, currentId)).title, 'Shared review');
  const restoredTags = await api('/api/session-tags', null, 'GET');
  assert.deepEqual(restoredTags.tags, [{ id: tagId, name: '迁移', count: 1 }]);
  assert.deepEqual((await getSession(a, currentId)).tagIds, [tagId]);
  assert.equal((await getSession(a, currentId)).handoffBackground, true, 'background placement survives restart');
  assert.equal((await handoff(a, currentId, b)).sessionId, review.sessionId, 'linked session ID survives restart');
  assert.equal((await getSession(b, review.sessionId)).workState.draft, '', 'cleared draft stays empty after restart and handoff');
  await editDraft(b, review.sessionId, 'keep A draft');
  await api(`/api/instances/${b.id}/select-session`, { sessionId: review.sessionId, connect: true });
  await send(b, review.sessionId, 'B reviewed the first draft');
  assert.equal((await getSession(b, review.sessionId)).handoffPending, undefined, 'successful reply consumes pending context');

  assert.equal((await handoff(b, review.sessionId, a)).sessionId, currentId, 'cross-CLI handoff resumes the original session');
  let aEntry = await getSession(a, currentId);
  assert.equal(aEntry.workState.draft, 'keep A draft');
  assert.equal(aEntry.workState.queue[0].text, 'keep A queue');
  const delta = (await handoffPromptBlocks(aEntry, transferReferences))[0].text;
  assert.match(delta, /B reviewed the first draft/);
  assert.doesNotMatch(delta, /A produced a first draft/);
  const eventCount = aEntry.events.length;
  await handoff(b, review.sessionId, a);
  aEntry = await getSession(a, currentId);
  assert.equal(aEntry.events.length, eventCount, 'repeated handoff does not duplicate history');

  const peer = await handoff(a, currentId, c);
  await send(c, peer.sessionId, 'C checked the changes');
  assert.equal((await handoff(c, peer.sessionId, a)).sessionId, currentId, 'same-CLI handoff resumes across accounts');
  aEntry = await getSession(a, currentId);
  const combined = (await handoffPromptBlocks(aEntry, transferReferences))[0].text;
  assert.match(combined, /B reviewed the first draft/);
  assert.match(combined, /C checked the changes/);
  durableStore = createDurableTaskStore(data);
  let render;
  if (durableStore) {
    owners.push([a.id, currentId]);
    render = durableStore.submit({
      profileId: a.id, sessionId: currentId, cwd: returned.cwd, toolId: 'video-studio', source: '视频制作',
    }, {
      requestId: randomUUID(), kind: 'render', title: 'Independent render', command: process.execPath,
      args: ['-e', 'console.log("render remains available"); setInterval(() => {}, 500)'],
    }, { PATH: process.env.PATH }, process.execPath);
    child.kill('SIGTERM');
    await once(child, 'exit');
    port = await startServer();
  }
  const group = aEntry.handoffGroup;
  const reset = await api(`/api/instances/${a.id}/reset-context`, { sessionId: currentId });
  const resetEntry = await getSession(a, reset.sessionId);
  assert.notEqual(reset.sessionId, currentId);
  assert.equal(resetEntry.handoffGroup, group);
  assert.equal(resetEntry.events.length, aEntry.events.length);
  assert.ok(resetEntry.events.every(packet => packet.historyOnly));
  assert.equal(resetEntry.workState.queue[0].text, 'keep A queue');
  assert.equal(resetEntry.workState.queueEnabled, false);
  assert.equal((await getSession(b, review.sessionId)).sessionId, review.sessionId);

  await api(`/api/instances/${c.id}/archive-session`, { sessionId: peer.sessionId });
  const preview = await api(`/api/instances/${a.id}/clear?sessionId=${reset.sessionId}`, null, 'GET');
  assert.deepEqual([preview.branches, preview.queued, preview.running], [3, 1, 0]);
  await api(`/api/instances/${a.id}/work-state`, {
    sessionId: reset.sessionId, value: { queue: [...resetEntry.workState.queue, { id: 'new-queued', text: 'new queued work' }] },
  }, 'PATCH');
  await assert.rejects(() => api(`/api/instances/${a.id}/clear`, { sessionId: reset.sessionId, preview }), /clear_scope_changed/);
  const latestPreview = await api(`/api/instances/${a.id}/clear?sessionId=${reset.sessionId}`, null, 'GET');
  assert.equal(latestPreview.queued, 2);
  const clean = await api(`/api/instances/${a.id}/clear`, { sessionId: reset.sessionId, preview: latestPreview });
  assert.equal(clean.removed.length, 3);
  assert.equal(clean.entry.handoffGroup, group);
  assert.equal(clean.entry.cwd, resetEntry.cwd);
  assert.equal(clean.entry.workState.draft, 'keep A draft');
  assert.equal(clean.entry.workState.queue?.length || 0, 0);
  assert.equal((await getSession(a, clean.sessionId)).events.length, 0);
  assert.ok(!(await api(`/api/instances/${c.id}/history`, null, 'GET')).sessions.some(row => row.sessionId === peer.sessionId));
  assert.ok((await api(`/api/instances/${a.id}/history`, null, 'GET')).sessions.some(row => row.sessionId === sibling.sessionId && row.keep));
  child.kill('SIGTERM');
  await once(child, 'exit');
  port = await startServer();
  const newReview = await handoff(a, clean.sessionId, b);
  assert.notEqual(newReview.sessionId, review.sessionId);
  assert.equal((await getSession(b, newReview.sessionId)).events.length, 0);
  if (render) {
    const background = `/api/instances/${b.id}/background-task`;
    const tasks = await api(`${background}?sessionId=${newReview.sessionId}`, null, 'GET');
    assert.equal(tasks.tasks.find(task => task.toolCallId === render.toolCallId)?.status, 'running');
    assert.equal((await api(background, { sessionId: newReview.sessionId, toolCallId: render.toolCallId, action: 'stop' })).requested, true);
    const deadline = Date.now() + 12000;
    let output;
    do {
      ({ output } = await api(background, { sessionId: newReview.sessionId, toolCallId: render.toolCallId, action: 'output' }));
      if (output) break;
      await delay(100);
    } while (Date.now() < deadline);
    assert.match(output, /render remains available/);
  }
  console.log('PASS: account context reset preserves transcript and peers, group clear removes archived branches and queues across restart');
  console.log('PASS: cross-CLI and same-CLI handoff, shared drafts, separate queues, restart, incremental context and deduplication');
  console.log('PASS: transfer files, uploads, local paths, symlinks, cross-provider session, draft/queue, source removal, target selection and failure preservation');
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  if (durableStore) {
    // The worker belongs to this test process, so a failed run must stop it here.
    for (const id of owners) for (const task of durableStore.list(...id)) durableStore.operate(...id, task.toolCallId, 'stop');
    await delay(100);
  }
  await fs.rm(root, { recursive: true, force: true });
}
