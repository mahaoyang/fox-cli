import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readCliLogs } from '../server/cli-logs.mjs';
import { logNotification } from '../public/modules/cli-logs.js';

const stream = new PassThrough();
const lines = [];
readCliLogs(stream, text => lines.push(text));
stream.write('\x1b[');
stream.write('31mERROR\x1b[0m codex_models_manager: failed to refresh available models: request timed out\n');
stream.end('ERROR connection failed');
await new Promise(resolve => stream.on('end', resolve));
assert.equal(lines[0], 'ERROR codex_models_manager: failed to refresh available models: request timed out');
assert.equal(logNotification(lines[0]), '');
assert.equal(logNotification(lines.join('\n')), 'ERROR connection failed');
assert.equal(logNotification('Kiro 模型列表查询失败：request timed out'), '');
assert.equal(logNotification('error: You are not logged in'), 'error: You are not logged in');
console.log('PASS: CLI logs decode split ANSI sequences and silence only background model diagnostics');
