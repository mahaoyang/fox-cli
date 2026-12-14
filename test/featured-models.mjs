import assert from 'node:assert/strict';
import { featuredModels, modelRelease, sortByRelease } from '../public/features/models/featured.js';

const make = (...values) => values.map(value => typeof value === 'string' ? { value } : value);
const values = list => list.map(model => model.value);

assert.deepEqual(modelRelease({ value: 'claude-opus-5-5' }), { family: 'opus', score: 505 });
assert.deepEqual(modelRelease({ value: 'claude-sonnet-5-5-2026-11-01' }), { family: 'sonnet', score: 505 });
assert.deepEqual(modelRelease({ value: 'claude-haiku-4-5-20251001' }), { family: 'haiku', score: 405 });
assert.deepEqual(modelRelease({ value: 'gpt-5.5-codex' }), { family: 'gpt-codex', score: 505 });
assert.equal(modelRelease({ value: 'auto' }).score, -1);
assert.equal(modelRelease({ value: 'opus-4' }).score < modelRelease({ value: 'opus-4-1' }).score, true);

const claude = make('claude-opus-4-1', 'claude-sonnet-4-5', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-opus-4-8', 'claude-sonnet-4');
assert.deepEqual(values(sortByRelease(make('a-3', 'auto', 'a-5', 'default'))), ['auto', 'default', 'a-5', 'a-3'], 'unversioned first, then newest first');
const shown = values(featuredModels(claude, 'claude-sonnet-5-5'));
assert.deepEqual(shown, ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-opus-4-8', 'claude-haiku-4-5']);
assert.equal(shown.length, 5);
for (const family of ['opus', 'sonnet', 'haiku', 'fable']) assert.ok(shown.some(value => value.includes(family)), `${family} represented`);
assert.ok(!shown.includes('claude-opus-4-1'), 'old versions do not crowd the compact list');
assert.ok(shown.indexOf('claude-opus-5-5') < shown.indexOf('claude-haiku-4-5'), 'newer models come first');
assert.deepEqual(values(featuredModels(claude, 'claude-opus-4-1')).includes('claude-opus-4-1'), true, 'the selected model always stays visible');
assert.equal(values(featuredModels(claude, 'claude-opus-5-5', { recent: ['claude-sonnet-4'] })).includes('claude-sonnet-4'), true, 'recently used models stay visible');
const withDefault = claude.map(model => model.value === 'claude-sonnet-4' ? { ...model, isDefault: true } : model);
assert.equal(values(featuredModels(withDefault, 'claude-opus-5-5')).includes('claude-sonnet-4'), true, 'CLI default stays visible');
assert.ok(values(featuredModels([...withDefault, ...make('claude-opus-6')], 'claude-opus-4-1', {
  recent: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-fable-5-2'],
})).includes('claude-opus-6'), 'recent picks leave room for a new release');
// A new release enters the list without any maintenance.
const next = [...claude, ...make('claude-opus-5-6')];
assert.equal(values(featuredModels(next, 'claude-sonnet-5-5'))[0], 'claude-opus-5-6');
assert.deepEqual(values(featuredModels(make('a', 'b'), 'b')), ['a', 'b'], 'short catalogs keep their order');
console.log('PASS: featured models rank by release, keep every family, and pin selected, default and recent models');
