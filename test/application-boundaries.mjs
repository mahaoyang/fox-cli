import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createBackendActions } from '../server/bootstrap/actions.mjs';
import { createSessionsRoutes } from '../server/transport/sessions.mjs';
import { createTaskActions } from '../server/application/tasks/actions.mjs';
import { createProfileQueries } from '../server/application/queries/profiles.mjs';
const current = { id: 'p', settings: { model: 'current' }, provider: 'kiro' };
let locked = false, imported = false;
const actions = createBackendActions({ instances: new Map([['p', current]]), lifecycle: { isLocked: () => locked, isProfileLocked: () => locked }, importingProfiles: { has: () => imported } });
const view = await actions.profiles({ operation: 'get-defaults', id: 'p', item: { settings: 'forged' } });
assert.deepEqual(view.value.settings, current.settings, 'facade resolves its own current profile');
await assert.rejects(actions.profiles({ operation: 'get-defaults', id: 'missing' }), /不存在/);
locked = true;
await assert.rejects(actions.profiles({ operation: 'delete', id: 'p' }), /正在处理/);
await assert.rejects(actions.sessions({ operation: 'create', id: 'p' }), /正在处理/);
assert.equal((await actions.profiles({ operation: 'get-defaults', id: 'p' })).status, 200, 'queries remain available during lifecycle operations');
locked = false; imported = true;
await assert.rejects(actions.profiles({ operation: 'update', id: 'p' }), /正在导入/);

// A use case can be invoked directly without creating a request or a server.
const taskActions = createTaskActions({ sessions: new Map([['p','s']]), promptService: { start: () => ({ promise: Promise.resolve({ stopReason: 'end_turn' }) }) } });
assert.deepEqual(await taskActions({ operation: 'prompt', id: 'p', item: current, input: { text: 'hello' } }), { status: 200, value: { result: { stopReason: 'end_turn' } } });

const entry = { sessionId: 's' };
Object.defineProperty(entry, 'events', { enumerable: true, get() { throw Error('history was loaded by metadata query'); } });
const { profile } = createProfileQueries({ runtimes: { records: {} }, instanceHome: () => '/profile', loginProcesses: new Map(), acpProcesses: new Map(), sessions: new Map(), activeSessionIds: () => [], runner: { list: () => [] }, queues: () => null, conversations: new Map([['p', new Map([['s', entry]])]]), managedWorkspace: () => false });
assert.equal(profile(current).conversations[0].sessionId, 's');

// An unmatched route must not consume the body needed by the next route.
const calls = [];
const route = createSessionsRoutes({ execute: async request => { calls.push(request); return { status: 201, value: { ok: true } }; } });
const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: 's', text: 'hello' }))]); req.method = 'POST';
let status, response;
const res = { writeHead: value => { status = value; }, end: value => { response = JSON.parse(value); } };
await route({ req, res, url: new URL('http://localhost'), id: 'p', action: 'unmatched' });
assert.equal(req.readableEnded, false);
await route({ req, res, url: new URL('http://localhost'), id: 'p', action: 'sessions' });
assert.equal(calls.length, 1); assert.equal(calls[0].operation, 'create');
assert.equal(calls[0].input.text, 'hello');
assert.equal('req' in calls[0], false); assert.equal('res' in calls[0], false);
assert.equal(status, 201); assert.deepEqual(response, { ok: true });
console.log('PASS: direct use cases, facade concurrency guards, current-state resolution, metadata-only projection and transport/body separation');
