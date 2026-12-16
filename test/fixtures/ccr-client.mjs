#!/usr/bin/env node
import assert from 'node:assert/strict';
import readline from 'node:readline';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const lines = readline.createInterface({ input: process.stdin });
const send = packet => process.stdout.write(JSON.stringify(packet) + '\n');
const record = value => appendFileSync(path.join(process.env.FOX_DATA_DIR, 'client-invocations'), value + '\n');

if (args.includes('--print')) {
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, 'test-ccr-key');
  assert.match(process.env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/api\/anthropic$/);
  const model = args[args.indexOf('--model') + 1];
  const resume = args.includes('--resume');
  const sessionId = args[args.indexOf(resume ? '--resume' : '--session-id') + 1];
  for await (const line of lines) {
    const request = JSON.parse(line);
    if (request.type === 'control_request' && request.request.subtype === 'stop_task') {
      assert.equal(request.request.task_id, 'ccr-preview');
      send({ type: 'control_response', response: { request_id: request.request_id, subtype: 'success' } });
      continue;
    }
    assert.equal(request.type, 'user');
    if (request.message.content[0]?.text === '/compact') {
      if (model === 'claude-haiku-5-5') {
        send({ type: 'assistant', local_command_run: { command: 'compact' }, local_command_outcome: { kind: 'failed' },
          message: { content: [{ type: 'text', text: 'Error: Not enough messages to compact' }] } });
      } else {
        send({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual' } });
      }
      send({ type: 'result', subtype: 'success', local_command: 'compact', session_id: sessionId });
      continue;
    }
    // Session capabilities may precede the user message.
    const userText = request.message.content.at(-1)?.text?.trimEnd().split('\n').at(-1);
    if (userText === 'First') {
      assert.equal(model, 'claude-haiku-5-5');
      assert.equal(args[args.indexOf('--effort') + 1], 'high');
    } else {
      assert.equal(model, 'claude-sonnet-4-6');
    }
    const project = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'fixture-project');
    mkdirSync(path.join(project, sessionId), { recursive: true });
    appendFileSync(path.join(project, `${sessionId}.jsonl`), line + '\n');
    record(resume ? 'claude/resume' : 'claude/new');
    send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'fixture-message' } } });
    send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude ' } } });
    send({ type: 'assistant', message: { id: 'fixture-message', model, usage: { input_tokens: 3000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 1000, output_tokens: 1000 }, content: [{ type: 'text', text: 'Claude reply' }] } });
    if (userText === 'Reuse Claude') {
      send({ type: 'system', subtype: 'background_tasks_changed', session_id: sessionId,
        tasks: [{ task_id: 'ccr-preview', task_type: 'local_bash', description: 'CCR preview' }] });
    }
    send({ type: 'result', subtype: 'success', session_id: sessionId, usage: { input_tokens: 3000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 1000, output_tokens: 1000 }, modelUsage: { [model]: { inputTokens: 90000, contextWindow: 200000 } } });
  }
} else {
  assert.equal(process.env.FOX_CCR_API_KEY, 'test-ccr-key');
  assert(args.includes('model_provider="fox_ccr"'));
  assert(args.some(arg => /^model_providers\.fox_ccr\.base_url="http:\/\/127\.0\.0\.1:\d+\/api\/openai\/v1"$/.test(arg)));
  let threadId;
  for await (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === 'thread/start') threadId = randomUUID();
    if (method === 'thread/resume' || method === 'turn/start') threadId = params.threadId;
    if (method === 'thread/delete') record(`codex/delete:${params.threadId}`);
    const result = {
      initialize: { userAgent: 'fixture' },
      'config/read': { config: {} },
      'model/list': { data: [] },
      'thread/delete': {},
      'thread/start': { thread: { id: threadId }, model: 'gpt-test' },
      'thread/resume': { thread: { id: threadId }, model: 'gpt-test' },
      'turn/start': { turn: { id: 'turn' } },
    }[method];
    assert(result, method);
    send({ id, result });
    if (method === 'thread/start') assert.equal(params.model, 'gpt-test');
    if (method === 'turn/start') {
      record('codex/turn');
      send({ method: 'item/agentMessage/delta', params: { threadId, itemId: 'message', delta: 'Codex reply' } });
      send({ method: 'thread/tokenUsage/updated', params: { threadId, tokenUsage: { last: { totalTokens: 24000 }, modelContextWindow: 100000 } } });
      send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn', status: 'completed' } } });
    }
  }
}
