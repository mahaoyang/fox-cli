import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readCliLogs } from '../server/infrastructure/logging/cli.mjs';

const stream = new PassThrough();
const lines = [];
readCliLogs(stream, text => lines.push(text));
stream.write('\x1b[');
stream.write('31mERROR\x1b[0m codex_models_manager: failed to refresh available models: request timed out\n');
stream.end('ERROR connection failed');
await new Promise(resolve => stream.on('end', resolve));
assert.equal(lines[0], 'ERROR codex_models_manager: failed to refresh available models: request timed out');
assert.equal(lines[1], 'ERROR connection failed');
console.log('PASS: CLI diagnostics preserve failures and decode split ANSI sequences');
