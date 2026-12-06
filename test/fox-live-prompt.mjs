import { referencePathExists } from '../server/infrastructure/files/paths.mjs';
import { createTransferReferenceResolver } from '../server/application/sessions/transfer-references.mjs';
const transferReferences = createTransferReferenceResolver(referencePathExists);
import { promptBlocks } from '../server/infrastructure/files/attachments.mjs';
import assert from 'node:assert/strict';
import { createPromptService } from '../server/application/tasks/prompt.mjs';

let enabled = false;
const calls = [];
const service = createPromptService({ transferReferences,
  promptBlocks,
  live: {
    enabled: () => enabled,
    directory: () => { throw new Error('unexpected automatic mailbox access'); },
    context: () => { throw new Error('unexpected automatic instruction access'); }
  },
  runner: { start: (_id, _sid, _kind, run) => run() },
  conversations: new Map([['p', new Map([['s', { events: [] }]])]]),
  lifecycle: { isLocked: () => false },
  initializations: new Map(),
  cancellingPrompts: new Set(),
  rpc: async (_id, _method, params) => { calls.push(params); return {}; },
  saveConversations() {},
  publish() {}
});
for (const state of [false, true, false]) {
  enabled = state;
  await service.start({ id: 'p' }, 's', { text: 'hello' });
  const params = calls.at(-1);
  assert.equal(params.prompt.some(block => block.text === 'fox-live/v1 instructions'), false);
  assert.equal(params.foxLiveDirectory, undefined);
  assert.equal(params.prompt.at(-1).text, 'hello');
}
console.log('PASS: ordinary prompts never inject live instructions or mailbox');
