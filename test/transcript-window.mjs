import assert from 'node:assert/strict';
import { createTranscriptWindow, transcriptView } from '../public/features/conversation/transcript-window.js';
const messages = Array.from({ length: 500 }, (_, index) => ({ text: `message ${index}` }));
const window = createTranscriptWindow(), view = transcriptView(600, 800);
const initial = window.range(messages, view);
assert(initial > 400);
let previous = initial;
for (let i = 0; i < 30; i++) {
  const start = window.more(messages, view);
  assert(start <= previous);
  assert.equal(window.range(messages, view), start);
  previous = start;
}
assert.equal(previous, 0);
assert.equal(window.range([], view), 0);
assert.equal(window.range([{ text: 'long '.repeat(10000) }], view), 0);

// Every tenth message is a reply; the rest are steps that a quiet mode folds or hides.
const steps = Array.from({ length: 1000 }, (_, i) => i % 10 ? { role: 'tool', output: 'x\n'.repeat(50) } : { role: 'assistant', text: 'reply' });
const replies = quiet => steps.slice(createTranscriptWindow().range(steps, transcriptView(900, 900, quiet), 'a')).filter(m => m.role === 'assistant').length;
assert(replies('hide') >= 40, 'hidden steps do not use up the window');
assert(replies(true) >= 20 && replies(true) > replies(false), 'a folded run counts once');
const switching = createTranscriptWindow();
const shown = switching.range(steps, transcriptView(900, 900, false), 'a');
assert(switching.range(steps, transcriptView(900, 900, 'hide'), 'a') < shown, 'changing the mode widens the window');

assert.equal(switching.range(steps, transcriptView(900, 900), 'a'), shown, 'returning to all steps at the bottom shrinks the DOM window');
const stored = steps.map((m, i) => ({ update: m.role === 'tool' ? { sessionUpdate: 'tool_call', toolCallId: i }
  : { sessionUpdate: 'agent_message_chunk', messageId: i, content: { type: 'text', text: 'reply' } } }));
assert(transcriptView(900, 900).filled(stored.slice(-64)));
assert(!transcriptView(900, 900, 'hide').filled(stored.slice(-64)));
assert(transcriptView(900, 900, 'hide').filled(stored.slice(-400)));
const chunks = Array.from({ length: 64 }, () => ({ sessionUpdate: 'agent_message_chunk', messageId: 'same', content: 'a' }));
assert(!view.filled(chunks), 'streamed chunks of one message share the row budget');
console.log('PASS: bounded transcript, older batches, stable range and session reset');
