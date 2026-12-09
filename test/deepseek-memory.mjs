import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeDeepseekTool } from '../server/infrastructure/providers/deepseek-tools.mjs';
import { createPageStore } from '../server/infrastructure/providers/deepseek-pages.mjs';
import { boundToolOutput, cacheHealth, fadeHistory, layerHistory } from '../server/infrastructure/providers/deepseek-memory.mjs';

const turn = (n, output) => [
  { role: 'user', content: [{ type: 'text', text: `q${n}` }, { type: 'image_url', image_url: { url: 'data:x' } }] },
  { role: 'assistant', content: '', tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ content: 'a'.repeat(1000) }) } }] },
  { role: 'tool', tool_call_id: `c${n}`, content: 'o'.repeat(output) },
];
const turns = (count, output) => Array.from({ length: count }, (_, n) => turn(n, output)).flat();

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-pages-'));
const store = createPageStore(directory, { pages: 100 });
const small = turns(5, 100);
assert.equal(fadeHistory(small, store), small, 'small savings keep the cached prefix');
const cold = { hitRate: 0.1 };
const long = turns(14, 8000), faded = fadeHistory(long, store, cold);
assert.equal(faded.length, long.length);
assert.deepEqual(faded.slice(-9), long.slice(-9), 'recent turns are untouched');
assert(faded[2].content.length < 500, 'far output is a stub');
assert(faded.at(-12 + 2).content.length > 1500 && faded.at(-12 + 2).content.length < 2100, 'middle output keeps head and tail');
assert.equal(faded[0].content[1].type, 'text');
const heavyTail = [...turns(5, 8000), ...turns(3, 100000)];
assert.equal(fadeHistory(heavyTail, store, { hitRate: 0.95 }), heavyTail, 'a warm cache is kept when rewriting would not pay off');
assert.notEqual(fadeHistory(heavyTail, store, cold), heavyTail, 'measured low cache reuse allows a worthwhile rewrite');
const reads = turns(14, 8000);
reads[1].tool_calls[0].function = { name: 'read_file', arguments: '{"path":"src/a.js"}' };
const archivedRead = fadeHistory(reads, store, cold)[2].content.match(/原文：(.+?)（/)[1];
assert.equal(fs.readFileSync(archivedRead, 'utf8'), reads[2].content, 'archive preserves a read result even if the original file moves or changes');
const page = faded[2].content.match(/原文：(.+?)（/)[1];
assert.equal(fs.readFileSync(page, 'utf8'), long[2].content, 'evicted output can be read back');
assert.doesNotThrow(() => JSON.parse(faded[1].tool_calls[0].function.arguments));

let history = turns(23, 10), calls = 0;
history[0].content[0].text = '这次不要动 README\n以后一律不要直接发布';
const summarize = async input => {
  assert.match(input, /^## user\n/, 'automatic summaries receive a plain historical transcript');
  assert(!input.includes('## system'), 'automatic summaries use evicted turns');
  return `s${++calls}\n细节`;
};
assert.equal(await layerHistory(history, summarize, store), history);
const hotReasoning = turns(8, 50);
hotReasoning[1].reasoning_content = 'analysis '.repeat(2000);
assert.notEqual(await layerHistory(hotReasoning, async () => 'memory', store, { window: 8000, hitRate: 0.99 }), hotReasoning, 'actual window pressure includes reasoning even with a hot cache');
assert.equal(cacheHealth({ cacheRead: 900, uncachedInput: 100 }), 0.9);
const firstOutput = boundToolOutput('signature_file.ts\n' + 'x'.repeat(16000), store);
assert(firstOutput.length < 4500);
assert.match(firstOutput, /原文/);
const signal = new AbortController().signal;
assert.equal((await store.search('signature_file.ts', signal)).length, 1);
fs.writeFileSync(path.join(directory, 'utf-eight.txt'), '字字a');
const fragment = await executeDeepseekTool('read_file', { path: 'utf-eight.txt', limit: 4 }, directory, signal);
assert.match(fragment, /^字\n.*offset：3/);
assert.equal(await executeDeepseekTool('read_file', { path: 'utf-eight.txt', limit: 4, offset: 3 }, directory, signal), '字a');
for (let round = 0; round < 25; round++) {
  history = [...history, ...turns(24 - history.filter(m => m.role === 'user').length, 10)];
  history = await layerHistory(history, summarize, store, { window: 2000 });
}
const memory = history.filter(message => message.role === 'system').map(message => message.content);
assert.deepEqual(memory.map(value => value.slice(0, 5)), ['[用户的要', '[远期索引', '[近期记忆', '[近期记忆', '[近期记忆'], 'memory stays bounded');
assert.match(memory[0], /以后一律不要直接发布/, 'user constraints stay verbatim');
assert(!memory[0].includes('这次不要动 README'), 'temporary requests do not become standing constraints');
assert.equal(memory[1].split('\n').length, 21, 'the cold index is bounded');
assert.equal(history[memory.length].role, 'user', 'verbatim history starts at a turn boundary');
const bounded = createPageStore(path.join(directory, 'bounded'), { pages: 2 });
for (const value of ['a', 'b', 'c']) bounded.write(value);
const unrelated = path.join(directory, 'bounded', 'notes.txt');
fs.writeFileSync(unrelated, 'keep');
bounded.reclaim();
assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
assert.equal(fs.readdirSync(path.join(directory, 'bounded')).filter(name => /^[0-9a-f]{16}\.txt$/.test(name)).length, 2, 'the oldest pages are reclaimed');
fs.rmSync(directory, { recursive: true, force: true });
console.log('PASS: DeepSeek history fades in batches and layered memory stays bounded');
