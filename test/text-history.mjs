import assert from 'node:assert/strict';
import { appendStoredAcpEvent } from '../server/domain/tool-history.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
const events = [], original = [];
function append(update, extra = {}) {
  const packet = { sessionId: 's', update, ...extra };
  original.push(structuredClone(packet));
  appendStoredAcpEvent(events, packet);
}
for (let i = 0; i < 10000; i++) append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你' } });
assert.equal(events.length, 1);
assert.equal(original[0].update.content.text, '你', 'live packets remain untouched');
append({ sessionUpdate: 'agent_message_chunk', messageId: 'next', content: { type: 'text', text: 'next' } });
assert.equal(events.length, 2, 'message identity is a boundary');
append({ sessionUpdate: 'session_info_update', _meta: { kind: 'turn_completion' } });
append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after turn' } });
append({ sessionUpdate: 'agent_message_chunk', replace: true, content: { type: 'text', text: 'replacement' } });
append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'annotated', annotations: [] } });
append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'historic' } }, { historyOrigin: 'old' });
assert.deepEqual(previewMessages(events), previewMessages(original));
for (let i = 0; i < 100; i++) append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'x'.repeat(1000) } });
assert.ok(events.filter(packet => packet.update.sessionUpdate === 'agent_thought_chunk').length >= 4);
assert.deepEqual(previewMessages(events), previewMessages(original));
console.log('PASS: lossless text-delta folding, untouched live packets, identity/metadata/turn boundaries and bounded segments');
