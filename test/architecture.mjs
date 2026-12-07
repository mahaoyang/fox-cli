import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve(new URL('..', import.meta.url).pathname);
async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : /\.(?:js|mjs|cjs)$/.test(entry.name) ? [path.join(directory, entry.name)] : []))).flat();
}
const files = [...['server.mjs', 'proxy-tools.mjs', 'runtimes.mjs', 'simulation.mjs'].map(name => path.join(root, name)), ...(await Promise.all(['server', 'shared', 'public'].map(dir => walk(path.join(root, dir))))).flat()].filter(file => !file.includes('/vendor/'));
const graph = new Map();
for (const file of files) {
  const imports = [];
  graph.set(file, imports);
  const source = await fs.readFile(file, 'utf8');
  for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\()\s*['"]([^'"]+)['"]/g)) {
    if (!specifier.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), specifier);
    imports.push(target);
    if (file.includes('/server/application/')) {
      assert.ok(!target.startsWith(path.join(root, 'server', 'infrastructure') + path.sep), `${path.relative(root, file)} must receive infrastructure through injected ports`);
    }
    if (file.includes('/server/application/')) assert.ok(!target.startsWith(path.join(root, 'server', 'transport') + path.sep), 'application services cannot depend on HTTP transport');
    await assert.doesNotReject(fs.access(target), `${path.relative(root, file)} has missing import ${specifier}`);
    if (file.includes('/server/') || file.endsWith('/server.mjs') || file.endsWith('/proxy-tools.mjs')) assert.ok(!target.startsWith(path.join(root, 'public') + path.sep), 'backend must not depend on frontend');
    if (file.includes('/server/application/')) {
    assert.doesNotMatch(source, /['"]node:(?:fs|http|https|net|tls|child_process|sqlite|readline|worker_threads)(?:\/[^'"]*)?['"]/, `${path.relative(root, file)} must receive external resources through injected ports`);
  }
  if (file.includes('/shared/')) assert.ok(target.startsWith(path.join(root, 'shared') + path.sep), 'shared policies cannot depend on an application');
    if (file.includes('/public/')) assert.ok(!target.startsWith(path.join(root, 'server') + path.sep), 'frontend must use transport contracts');
  }
  if (file.includes('/shared/') || file.includes('/server/domain/')) {
    assert.doesNotMatch(source, /['"]node:|\b(?:Buffer|process|document|window|localStorage)\s*\./, `${path.relative(root, file)} contains platform dependencies`);
  }
  if (file.includes('/shared/policies/')) assert.doesNotMatch(source, /\b(?:document|window|localStorage)\s*\./, 'shared policy must not access browser state');
}
console.log('PASS: production import graph, shared pure policies and frontend/backend boundaries');

const visited = new Set(), visiting = new Set();
function checkCycles(file, trail = []) {
  if (visited.has(file)) return;
  assert.ok(!visiting.has(file), `circular dependency: ${[...trail, file].map(name => path.relative(root, name)).join(' -> ')}`);
  visiting.add(file);
  for (const target of graph.get(file) || []) checkCycles(target, [...trail, file]);
  visiting.delete(file); visited.add(file);
}
for (const file of graph.keys()) checkCycles(file);
console.log('PASS: acyclic production imports and application/transport boundary');

// Layer directions are a contract, independent of the current directory names.
const serverRoot = path.join(root, 'server') + path.sep;
function layer(file) { return file.startsWith(serverRoot) ? path.relative(serverRoot, file).split(path.sep)[0] : null; }
const forbidden = {
  foundation: ['domain', 'infrastructure', 'application', 'transport', 'bootstrap'],
  domain: ['infrastructure', 'application', 'transport', 'bootstrap'],
  infrastructure: ['application', 'transport', 'bootstrap'],
  application: ['transport', 'bootstrap'],
  transport: ['application', 'bootstrap'],
};
for (const [file, imports] of graph) {
  const ownLayer = layer(file);
  for (const target of imports) assert.ok(!forbidden[ownLayer]?.includes(layer(target)), `${path.relative(root, file)} must not depend on ${path.relative(root, target)}`);
  const source = await fs.readFile(file, 'utf8');
  if (['domain', 'foundation'].includes(ownLayer)) assert.doesNotMatch(source, /from\s+['"]node:(?:fs|http|https|net|child_process|sqlite|worker_threads)(?:\/[^'"]*)?['"]/, 'rules and concurrency primitives must not own external resources');
  if (ownLayer === 'application') {
    assert.doesNotMatch(source, /\b(?:req|res)\.(?:method|headers|writeHead|end|socket)\b/, 'application use cases must not operate HTTP objects');
    if (!file.includes('/state/')) assert.doesNotMatch(source, /\b(?:instances|conversations|sessions)\.(?:set|delete|clear)\(/, 'business collections must be changed by their state owner');
    assert.doesNotMatch(source, /entry\.events\.(?:push|splice|pop|shift|unshift|sort|reverse)\(/, 'history mutations must use the explicit history boundary');
  }
}
const entry = await fs.readFile(path.join(root, 'server.mjs'), 'utf8');
assert.doesNotMatch(entry, /new Map\(|createServer\(|setInterval\(/, 'entry point only starts the assembled backend');
console.log('PASS: six backend layers, atomic resource boundaries, state ownership, explicit history mutations and minimal entry point');

// Context figures: the standard layer stays free of CLI names; CLI quirks live in adapters/.
assert.doesNotMatch((await fs.readFile(path.join(root, 'shared/policies/context-usage/common.js'), 'utf8')).replace(/^\/\/.*$/gm, ''), /kiro|codex|claude|deepseek|ccr/i, 'context standard layer must not name a CLI');
console.log('PASS: context standard layer is CLI independent');
