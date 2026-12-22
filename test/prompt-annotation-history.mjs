import assert from 'node:assert/strict';
import { createPromptUndo } from '../public/features/composer/prompt-undo.js';
import { createAnnotationDrafts } from '../public/features/composer/annotation-drafts.js';

function setup() {
  const records = new Map();
  const resources = { get: key => records.get(key) || {}, set: (key, patch) => records.set(key, structuredClone({ ...records.get(key), ...patch })) };
  const drafts = createAnnotationDrafts(resources);
  const history = createPromptUndo(ids => drafts.retain('s', ids));
  const set = ids => drafts.restore('s', ids);
  const record = text => history.record(text, [text.length, text.length], drafts.get('s').map(item => item.id));
  const move = redo => { const entry = history.move(redo); if (entry) set(entry.annotations); return entry; };
  return { drafts, history, set, record, move };
}
const item = { id: 'persistent-id', instruction: 'original' };
{
  const { drafts, history, record, move } = setup();
  drafts.set('s', [item]); history.reset('', [item.id]);
  drafts.set('s', [{ ...item, instruction: 'latest' }]);
  record('body');
  move(false);
  assert.equal(drafts.get('s')[0].instruction, 'latest', 'body undo never rolls back annotation content');
  drafts.set('s', []); record('');
  move(false);
  assert.equal(drafts.get('s')[0].instruction, 'latest', 'undo deletion restores latest resource');
  move(true); assert.deepEqual(drafts.get('s'), [], 'redo removes whole reference');
  history.reset('');
  drafts.restore('s', [item.id]);
  assert.equal(drafts.get('s')[0].instruction, '', 'reset releases unreferenced cached content; miss creates resource');
}
{
  const { drafts, history, record, move } = setup();
  history.reset('');
  drafts.set('s', [item]); record('');
  move(false);
  record('branch');
  drafts.restore('s', [item.id]);
  assert.equal(drafts.get('s')[0].instruction, '', 'discarded redo branch releases resources');
}
for (const mode of ['count', 'bytes']) {
  const { drafts, history, record } = setup();
  drafts.set('s', [item]); history.reset('', [item.id]);
  drafts.set('s', []); record('deleted');
  if (mode === 'count') for (let i = 0; i < 100; i++) record(String(i));
  else record('x'.repeat(1024 * 1024 + 1));
  drafts.restore('s', [item.id]);
  assert.equal(drafts.get('s')[0].instruction, '', `${mode} history eviction releases cached resource`);
}
{
  const { drafts, history, record } = setup();
  drafts.set('s', [item]); history.reset('', [item.id]);
  drafts.set('s', []); record('deleted');
  drafts.restore('other-session', [item.id]);
  assert.equal(drafts.get('other-session')[0].instruction, '', 'cached content cannot cross session boundaries');
  drafts.restore('s', [item.id]);
  drafts.set('s', [{ ...item, instruction: 'edited after restore' }]);
  drafts.set('s', []); record('deleted again');
  drafts.restore('s', [item.id]);
  assert.equal(drafts.get('s')[0].instruction, 'edited after restore', 'a second deletion retains the latest active content');
}
console.log('PASS annotation reference history: latest content, undo/redo, miss, branch/reset and capacity release');
