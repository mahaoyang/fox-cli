import assert from 'node:assert/strict';
import { commandPort, describeCommand } from '../public/features/conversation/background-tasks.js';

for (const [command, name, port] of [
  ['cd /a/web && PORT=3000 npm run dev', 'npm run dev · web', '3000'],
  ['vite --port=5173', 'vite', '5173'],
  ['python3 -m http.server 8000', 'python3 http.server', '8000'],
  ['docker run -p 8080:80 nginx', 'docker run nginx', '8080'],
  ['mkdir -p 2026 && make', 'make', ''],
  ['npm test', 'npm test', ''],
]) assert.deepEqual([describeCommand(command), commandPort(command)], [name, port], command);
console.log('PASS: background commands are reduced to what they run and the port they name');
