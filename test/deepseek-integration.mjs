import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-ds-app-'));
let child;
try {
  child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: root, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stderr.on('data', chunk => errors += chunk);
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errors || 'startup timeout')), 15000);
    child.stdout.on('data', chunk => { output += chunk; const match = output.match(/FOX_READY:(\d+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(errors)); });
  });
  const api = async (url, body, method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json(); assert(response.ok, JSON.stringify(value)); return value;
  };
  const created = await api('/api/instances', { provider: 'deepseek', name: 'ds', apiKey: 'dummy-not-a-live-key' });
  const id = created.instance.id;
  assert.equal(created.instance.provider, 'deepseek');
  assert(!JSON.stringify(created).includes('dummy-not-a-live-key'));
  const connected = await api(`/api/instances/${id}/start`, {});
  assert.equal(connected.init.agentInfo.name, 'DeepSeek API', 'connect never launches Kiro or Codex');
  const session = await api(`/api/instances/${id}/sessions`, {});
  assert.equal(session.session.configOptions[0].currentValue, 'deepseek-flash');
  const models = await api(`/api/instances/${id}/model-options`, null, 'GET');
  assert(models.configOptions[0].options.some(option => option.value === 'deepseek-v4-pro'));
  await api(`/api/instances/${id}/stop`, {});
  const loaded = await api(`/api/instances/${id}/select-session`, { sessionId: session.sessionId, connect: true });
  assert.equal(loaded.sessionId, session.sessionId, 'restart resumes profile-local API history without network discovery');
  const settings = await api('/api/settings', null, 'GET');
  assert(settings.settings.tools.deepseek);
  await api(`/api/instances/${id}/stop`, {});
  const updated = await api(`/api/instances/${id}`, { apiKey: 'replacement-key' }, 'PATCH');
  assert(!JSON.stringify(updated).includes('replacement-key'));
  const state = await api('/api/state', null, 'GET');
  assert(!JSON.stringify(state).includes('replacement-key'));
  console.log('PASS: DeepSeek profile creation, secret isolation, connection, model catalog, session creation/recovery and key replacement');
} finally { if (child && child.exitCode == null) { child.kill('SIGTERM'); await once(child, 'exit'); } await fs.rm(root, { recursive: true, force: true }); }
