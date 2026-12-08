import { storybookInstructionRequest } from '../public/components/session-panels/storybook-content.js';
import assert from 'node:assert/strict';
import { normalizeStorybook } from '../shared/contracts/storybook.js';
import { latestStorybook } from '../public/components/session-panels/storybook.js';
import { citeInstructions } from '../shared/contracts/flow-cites.js';
const raw = {
  shots: [
    {
      id: 'a',
      title: '开场',
      image: '/tmp/a.png',
      frames: [{ id: 'f', title: '转头' }]
    },
    { id: 'b', title: '结尾' }
  ]
};
const graph = normalizeStorybook(raw);
assert.deepEqual(normalizeStorybook(JSON.parse(JSON.stringify(graph))), graph);
assert.deepEqual(graph.edges, [
  { from: 'a', to: 'b', label: '' },
  { from: 'a', to: 'f', label: '' }
]);
assert.equal(graph.nodes[1].shotId, 'a');
assert.equal(graph.nodes[0].artifacts[0].path, '/tmp/a.png');
assert.throws(() =>
  normalizeStorybook({
    shots: [{ id: 'a', title: 'a', frames: [{ id: 'a', title: 'b' }] }]
  })
);
assert.throws(() => normalizeStorybook({ shots: [] }));
const text = '```fox-storybook\n' + JSON.stringify(raw) + '\n```';
assert.equal(latestStorybook([{ role: 'user', text }]), null);
assert.deepEqual(
  latestStorybook([
    { role: 'assistant', text },
    { role: 'assistant', text: '```fox-storybook\n{}\n```' }
  ]),
  graph
);
assert.match(citeInstructions({ items: [{ protocol: 'fox-storybook' }] }), /完整 fox-storybook/);
console.log('storybook contract and recovery passed');

const bounded = normalizeStorybook({
  shots: [{ id: 's', title: 'x'.repeat(200), description: 123, status: 'unknown' }]
});
assert.equal(bounded.shots[0].title.length, 160);
assert.equal(bounded.shots[0].description, '123');
assert.equal(bounded.shots[0].status, 'pending');

for (const mode of ['plan', 'analysis']) {
  const request = storybookInstructionRequest(mode);
  assert.equal(request.live, false);

}
assert.match(storybookInstructionRequest('plan').text, /不调用图片生成能力/);
assert.match(storybookInstructionRequest('plan').text, /省略所有 image 字段/);
assert.match(storybookInstructionRequest('analysis').text, /已完成时直接盘点实际成果/);
assert.match(storybookInstructionRequest('analysis').text, /先按当前任务要求完成剩余工作，再盘点并写入故事书/);

for (const mode of ['plan', 'analysis']) {
  const request = storybookInstructionRequest(mode, true);
  assert.equal(request.live, true);
  assert.match(request.text, /实时/);
  assert.doesNotMatch(request.text, /非实时/);
}

const { flowInstructionToken, readFlowInstruction, flowInstructionLabel } = await import('../shared/contracts/flow-instruction.js');
const liveToken = flowInstructionToken({ protocol: 'fox-storybook', mode: 'analysis', ...storybookInstructionRequest('analysis', true) });
const decoded = readFlowInstruction(liveToken.match(/⟦框图指令:([^⟧]+)⟧/)[1]);
assert.equal(decoded.live, true);
assert.equal(flowInstructionLabel(decoded), '故事书分析 · 实时');

// Only the explicit protocol fence can restore a storybook.
for (const text of [JSON.stringify(raw), '```json\n' + JSON.stringify(raw) + '\n```', '```\n' + JSON.stringify(raw) + '\n```']) {
  assert.equal(latestStorybook([{ role: 'assistant', text }]), null);
}
for (const mode of ['plan', 'analysis']) {
  for (const live of [false, true]) {
    const request = storybookInstructionRequest(mode, live);
    const example = request.text.match(/```fox-storybook\n([\s\S]*?)\n```/);
    assert.ok(example);
    assert.ok(normalizeStorybook(JSON.parse(example[1])).shots.length);
    assert.match(request.text, /不得使用 json/);
  }
}
