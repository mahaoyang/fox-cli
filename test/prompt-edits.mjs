import assert from 'node:assert/strict';
import { backgroundInsertion, copiedText, cutRange, deletionRange, splitsTask } from '../public/features/composer/prompt-edits.js';

const draft = '前【后台执行：中文】后';
const start = draft.indexOf('【'), from = draft.indexOf('中文'), to = draft.indexOf('】'), end = to + 1;
assert.equal(backgroundInsertion(draft, from, to), null);
assert.equal(backgroundInsertion(draft, end, end).caret, end + '【后台执行：'.length);
assert.equal(backgroundInsertion('前中文后', 1, 3).text, draft.slice(start, end));
assert.equal(splitsTask(draft, start, to), true);
assert.equal(splitsTask(draft, from, to), false);
assert.equal(splitsTask(draft, start, end), false);
assert.deepEqual(cutRange(draft, from, end), [from, to]);
assert.deepEqual(cutRange(draft, start, end), [start, end]);

for (const [direction, inside, outside] of [['Backward', from, end], ['Forward', to, start]]) {
  for (const unit of ['Content', 'Word']) {
    const type = 'delete' + unit + direction;
    assert.equal(deletionRange(draft, inside, inside, type), null);
    assert.deepEqual(deletionRange(draft, outside, outside, type), [start, end]);
  }
}
// Copying never leaks half a shell, whichever edge the selection crosses.
for (const [a, b, copied] of [[from, to, '中文'], [from, end, '中文'], [start, to, '中文'], [from + 1, draft.length, '文后'], [0, from + 1, '前中'],
  [start + 2, from + 1, '中'], [to, end, ''], [start, end, draft.slice(start, end)], [0, draft.length, draft], [0, 1, '前']]) {
  assert.equal(copiedText(draft, a, b), copied, `${a}-${b}`);
}
assert.equal(copiedText('【后台执行：甲】和【后台执行：乙丙】', 6, 16), '甲和乙');
const files = '\n⟦a⟧⟦b⟧';
assert.deepEqual(deletionRange(files, 1, 1, 'deleteContentBackward'), [0, 1]);
assert.deepEqual(deletionRange(files, 1, 1, 'deleteContentForward'), [1, 4]);
assert.deepEqual(deletionRange(files, 4, 4, 'deleteContentBackward'), [1, 4]);
assert.deepEqual(deletionRange(files, 2, 6, 'deleteByCut'), [1, files.length]);
assert.deepEqual(deletionRange('abc', 1, 1, 'deleteContentBackward'), [1, 1]);
console.log('PASS: task boundaries, adjacent attachment tokens and native deletion ranges');
