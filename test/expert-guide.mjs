import assert from 'node:assert/strict';
import { expertIndex, expertHelp } from '../server/domain/expert-guide.mjs';
import { expertTool } from '../server/domain/expert-tool.mjs';

const { action, field } = expertTool.inputSchema.properties;
const all = ['toolOn', 'toolOff', 'channel', 'playlists'];
const guide = expertHelp(undefined, all);
for (const name of action.enum.filter(name => name !== 'help')) {
  assert(expertHelp(name, all).actions.includes(name), name);
}
for (const name of field.enum) assert(expertHelp(name, all).fields.includes(name), name);
for (const video of [all, ['toolOn', 'toolOff'], []]) {
  const index = expertIndex(video);
  const { topics } = expertHelp(undefined, video);
  for (const key of Object.keys(topics)) {
    assert(index.includes(key));
    const details = expertHelp(key, video);
    assert(!index.includes(details.usage));
    assert(details.actions.includes(details.example.action));
    for (const next of details.next) assert(Object.hasOwn(topics, next));
  }
}
assert(guide.topics.video);
const toolsOnly = ['toolOn', 'toolOff'];
assert(!expertIndex(toolsOnly).includes('频道'));
assert.equal(expertHelp('tools', toolsOnly).example.field, 'tools');
assert(!expertHelp('video', toolsOnly).fields.includes('playlists'));
assert.equal(expertHelp('channel', toolsOnly).topic, undefined);
assert.deepEqual(field.enum.filter(name => ['title', 'description'].includes(name)),
  expertTool.inputSchema.properties.edits.items.properties.field.enum);
assert(!expertIndex([]).includes('video'));
assert(!expertHelp('channel', []).topics.video);
assert.equal(expertHelp('clearQueue', all).topic, 'queues');
assert.equal(expertHelp('description', all).topic, 'edit');
console.log('PASS: every expert action and field has on-demand guidance and live topic links');
