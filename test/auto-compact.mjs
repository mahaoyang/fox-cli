import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { bindAutoCompact } from '../public/features/composer/auto-compact.js';
const input = new EventTarget();
input.value = 'draft';
let count = 0, release;
const state = { key: 'p:s', enabled: true, busy: false, queued: false, blocked: false, supported: true, running: true, usage: 90, threshold: 80 };
bindAutoCompact({ input, snapshot: () => state, compact: () => { count++; return new Promise(resolve => { release = resolve; }); } });
const edit = (type = 'input') => input.dispatchEvent(new Event(type));
edit('promptchange');
assert.equal(count, 0, 'draft restoration does not compact');
await setImmediate(); assert.equal(count, 0, 'reply completion alone does not compact');
state.busy = true; edit(); assert.equal(count, 0, 'no compression while one is running');
state.busy = false;
input.value = ''; edit(); assert.equal(count, 0, 'clearing input does not compact');
input.value = 'pasted text'; edit(); assert.equal(count, 1, 'first edit after reply starts compression before submit');
edit(); edit('compositionend'); assert.equal(count, 1, 'edits cannot race an in-flight compression');
state.blocked = true; release(); await setImmediate(); edit(); assert.equal(count, 1, 'one compression per reply turn');
state.blocked = false; state.usage = 10; edit(); assert.equal(count, 1, 'below threshold');
state.usage = 90; state.queued = true; edit(); assert.equal(count, 1, 'queued work cannot be overtaken');
state.queued = false;
const composing = new Event('input'); composing.isComposing = true; input.dispatchEvent(composing);
assert.equal(count, 1, 'wait for committed IME text');
edit('compositionend'); assert.equal(count, 2, 'committed IME text triggers on the next turn');
release(); await setImmediate();
{
  // Keystroke cost: below threshold or disabled, no session/queue lookup may run.
  let reads = 0;
  const lazy = { enabled: true, usage: 10, threshold: 80, get key() { reads++; return 'p:s'; }, get queued() { reads++; return false; }, get blocked() { reads++; return false; }, get supported() { reads++; return true; }, get running() { reads++; return true; }, busy: false };
  const box = new EventTarget(); box.value = 'text';
  bindAutoCompact({ input: box, snapshot: () => lazy, compact: async () => {} });
  for (let i = 0; i < 1000; i++) box.dispatchEvent(new Event('input'));
  assert.equal(reads, 0, 'below threshold: no expensive lookups');
  lazy.usage = 90; lazy.enabled = false;
  box.dispatchEvent(new Event('input')); assert.equal(reads, 0, 'disabled: no expensive lookups');
  lazy.enabled = true; box.value = '   ';
  box.dispatchEvent(new Event('input')); assert.equal(reads, 0, 'blank input: no expensive lookups');
}
console.log('PASS: edit-only automatic compression, idle gating, draft restoration, IME and duplicate suppression');
