import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const source = await fs.readFile(new URL('../public/features/settings/template-models.js', import.meta.url), 'utf8');
const calls = [];
const model = (value, name = value) => ({ id: 'model', options: [{ value, name }] });
let instances = [
  { id: 'mock', provider: 'kiro', simulation: true, conversations: [{ session: { configOptions: [model('simulation', '模拟测试')] } }] },
  { id: 'real', provider: 'kiro', conversations: [{ session: { configOptions: [model('real-model')] } }] },
];
globalThis.__templateModelApi = async path => {
  calls.push(path);
  if (path === '/api/state') return { instances };
  if (path === '/api/settings') return { settings: { modelCatalogs: { kiro: [{ value: 'simulation', name: '模拟测试' }] } } };
  if (path === '/api/instances/real/model-options') return { configOptions: [model('live-model')] };
  throw new Error('Unexpected API request: ' + path);
};
try {
  const isolated = source.replace("'../../../shared/policies/config-options.js'", JSON.stringify(new URL('../shared/policies/config-options.js', import.meta.url).href)).replace("import { esc } from '../../ui/dom.js';", 'const esc = s => String(s);').replace("import { api } from '../../core/api.js';", 'const api = globalThis.__templateModelApi;');
  const { templateModels } = await import('data:text/javascript;base64,' + Buffer.from(isolated).toString('base64'));
  const options = await templateModels('kiro', 'simulation');
  assert.match(options, /real-model/);
  assert.match(options, /live-model/);
  assert.doesNotMatch(options, /simulation|模拟测试/);
  assert.ok(!calls.some(path => path.includes('/mock/')));
  instances = instances.filter(i => i.simulation);
  assert.equal(await templateModels('kiro'), '<option value="">CLI 默认</option>');
  console.log('PASS: real model catalogs exclude simulation profiles, cached models and saved simulation selections');
} finally {
  delete globalThis.__templateModelApi;
}
