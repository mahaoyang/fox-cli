import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPageStore } from '../server/infrastructure/providers/deepseek-pages.mjs';
import { fadeHistory, layerHistory } from '../server/infrastructure/providers/deepseek-memory.mjs';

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
const long = turns(14, 8000), faded = fadeHistory(long, store);
assert.equal(faded.length, long.length);
assert.deepEqual(faded.slice(-9), long.slice(-9), 'recent turns are untouched');
assert(faded[2].content.length < 500, 'far output is a stub');
assert(faded.at(-12 + 2).content.length > 1500 && faded.at(-12 + 2).content.length < 2100, 'middle output keeps head and tail');
assert.equal(faded[0].content[1].type, 'text');
const heavyTail = [...turns(5, 8000), ...turns(3, 100000)];
assert.equal(fadeHistory(heavyTail, store), heavyTail, 'a warm cache is kept when rewriting would not pay off');
assert.notEqual(fadeHistory(heavyTail, store, { idle: 2 * 60 * 60 * 1000 }), heavyTail, 'an expired cache makes fading free');
const reads = turns(14, 8000);
reads[1].tool_calls[0].function = { name: 'read_file', arguments: '{"path":"src/a.js"}' };
assert.match(fadeHistory(reads, store)[2].content, /^〔已换出，需要时重新读取 src\/a\.js〕/, 'clean pages are not stored');
const page = faded[2].content.match(/原文：(.+?)（/)[1];
assert.equal(fs.readFileSync(page, 'utf8'), long[2].content, 'evicted output can be read back');
assert.doesNotThrow(() => JSON.parse(faded[1].tool_calls[0].function.arguments));

let history = turns(23, 10), calls = 0;
history[0].content[0].text = '帮我看下\n以后一律不要直接发布';
const summarize = async input => {
  assert(input.every(message => message.role !== 'system'), 'summaries are only made from originals');
  return `s${++calls}\n细节`;
};
assert.equal(await layerHistory(history, summarize, store), history);
for (let round = 0; round < 25; round++) {
  history = [...history, ...turns(24 - history.filter(m => m.role === 'user').length, 10)];
  history = await layerHistory(history, summarize, store);
}
const memory = history.filter(message => message.role === 'system').map(message => message.content);
assert.deepEqual(memory.map(value => value.slice(0, 5)), ['[用户的要', '[远期索引', '[近期记忆', '[近期记忆', '[近期记忆'], 'memory stays bounded');
assert.match(memory[0], /以后一律不要直接发布/, 'user constraints stay verbatim');
assert.equal(memory[1].split('\n').length, 21, 'the cold index is bounded');
assert.equal(history[memory.length].role, 'user', 'verbatim history starts at a turn boundary');
const bounded = createPageStore(path.join(directory, 'bounded'), { pages: 2 });
for (const value of ['a', 'b', 'c']) bounded.write(value);
assert.equal(fs.readdirSync(path.join(directory, 'bounded')).length, 2, 'the oldest pages are reclaimed');
fs.rmSync(directory, { recursive: true, force: true });
console.log('PASS: DeepSeek history fades in batches and layered memory stays bounded');
