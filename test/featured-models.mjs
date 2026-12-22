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

// Antigravity: Orchestrator modes must not displace versioned Gemini/Claude models.
const antigravity = [
  { value: 'MODEL_GEMINI_4_NEON', name: 'Gemini 4 Neon' },
  { value: 'MODEL_GEMINI_4_CARBON', name: 'Gemini 4 Carbon' },
  { value: 'MODEL_GEMINI_4_HYDROGEN', name: 'Gemini 4 Hydrogen' },
  { value: 'MODEL_ORCHESTRATOR_NEON', name: 'Orchestrator (Neon)' },
  { value: 'MODEL_ORCHESTRATOR_CARBON', name: 'Orchestrator (Carbon)' },
  { value: 'MODEL_ORCHESTRATOR_ARGON', name: 'Orchestrator (Argon)' },
  { value: 'claude-opus-5.5', name: 'Claude Opus 5.5' },
  { value: 'claude-sonnet-5-5-2026-11-01', name: 'Claude Sonnet 5.5' },
];
assert.deepEqual(values(featuredModels(antigravity, 'MODEL_GEMINI_4_NEON')), [
  'claude-opus-5.5',
  'claude-sonnet-5-5-2026-11-01',
  'MODEL_GEMINI_4_NEON',
  'MODEL_GEMINI_4_CARBON',
  'MODEL_GEMINI_4_HYDROGEN',
], 'Antigravity shows standalone Gemini/Claude models before Orchestrator modes');
assert.ok(values(featuredModels(antigravity, 'MODEL_ORCHESTRATOR_NEON')).includes('MODEL_ORCHESTRATOR_NEON'), 'a selected Orchestrator mode still stays visible');

// The catalog agy 1.6 returns: Helium carries no number but belongs to the current generation.
const agy = make('gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'claude-opus-5-5', 'claude-sonnet-5-5');
assert.deepEqual(values(featuredModels(agy, 'gemini-4-neon')), ['claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-helium']);
assert.deepEqual(values(sortByRelease(agy)).slice(-2), ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator']);
// Its Claude models and Orchestrator modes stay behind "more", even when used recently, unless one is selected.
const gemini = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'];
assert.deepEqual(values(featuredModels(agy, 'gemini-4-neon', { provider: 'antigravity', recent: ['claude-opus-5-5'] })), gemini);
assert.deepEqual(values(featuredModels(agy, 'claude-opus-5-5', { provider: 'antigravity' })), [...gemini, 'claude-opus-5-5']);
assert.ok(values(featuredModels(agy, 'gemini-pro-orchestrator', { provider: 'antigravity' })).includes('gemini-pro-orchestrator'));
assert.deepEqual(values(sortByRelease(agy, 'antigravity')), [...gemini, 'claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator']);

// Codex: unversioned research models must not jump ahead of versioned GPT releases.
const codex = make('gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-cyber', 'gpt-rosalind-research', 'gpt-rosalind-discovery');
const codexShown = values(featuredModels(codex, 'gpt-6.1-sol'));
assert.deepEqual(codexShown, ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-luna', 'gpt-5.6-cyber']);
assert.equal(values(sortByRelease(codex)).at(-1), 'gpt-rosalind-discovery');

// Multi-brand catalogs (CCR): higher version numbers in one vendor do not crowd out another vendor.
const ccr = make('gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-luna', 'gpt-5.6-cyber', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5');
const ccrShown = values(featuredModels(ccr, 'gpt-6.1-sol'));
assert.ok(ccrShown.includes('claude-opus-5-5') && ccrShown.includes('claude-sonnet-5-5'), 'CCR keeps newest Claude models alongside GPT-6');
assert.ok(ccrShown.includes('gpt-6.1-sol') && ccrShown.includes('gpt-6.1-terra'), 'CCR keeps newest GPT models');

// Claude Code aliases resolve their version from resolvedModel while default stays pinned first.
const claudeAliases = [
  { value: 'default', name: 'Claude Code 默认 · Opus 5.5', resolvedModel: 'claude-opus-5-5', isDefault: true },
  { value: 'haiku', name: 'Haiku 5.5', resolvedModel: 'claude-haiku-5-5' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
  { value: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5' },
];
assert.equal(values(sortByRelease(claudeAliases))[0], 'default');
assert.equal(modelRelease(claudeAliases[1]).score, 505);

console.log('PASS: featured models rank by release, keep every family, and pin selected, default and recent models');
