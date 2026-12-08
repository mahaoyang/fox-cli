import assert from 'node:assert/strict';
import { flowInstructionRequest } from '../public/components/session-panels/flow-panel-content.js';

for (const realtime of [false, true]) {
  const analysis = flowInstructionRequest('analysis', realtime);
  assert.equal(analysis.live, false);
  assert.match(analysis.text, /Fox 非实时框图协议 fox-flow\/v1/);
  assert.match(analysis.text, /不重新执行历史任务/);
}
const offline = flowInstructionRequest('plan');
assert.equal(offline.live, false);
assert.match(offline.text, /完整的 fox-flow JSON/);
const live = flowInstructionRequest('plan', true);
assert.equal(live.live, true);
assert.doesNotMatch(live.text, /Fox 非实时框图协议/);
assert.match(live.text, /停止本任务所有 watch/);
for (const mode of ['plan', 'analysis']) {
  const { text } = flowInstructionRequest(mode);
  assert.match(text, /默认每次手动注入都开启一个独立范围/);
  assert.match(text, /只有用户明确要求继续同一任务/);
  assert.match(text, /下一条普通消息不自动延续/);
}
console.log('PASS: offline defaults, live planning only and explicit lifecycle boundaries');
