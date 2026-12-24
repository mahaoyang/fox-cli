import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : /\.(?:js|mjs|cjs)$/.test(entry.name) ? [path.join(directory, entry.name)] : []))).flat();
}
const files = [
  path.join(root, 'server.mjs'),
  ...(await Promise.all(['server', 'shared', 'public', 'electron'].map(dir => walk(path.join(root, dir))))).flat(),
].filter(file => !file.includes(path.sep + 'vendor' + path.sep));

const relative = file => path.relative(root, file).split(path.sep).join('/');
const graph = new Map();
const sources = new Map();
const resourceImports = /^node:(?:fs|http|https|net|tls|child_process|sqlite|readline|worker_threads)(?:\/|$)/;
const dependencyPattern = /(?:\bfrom\s+|\bimport\s+(?=['"])|\b(?:import|require)\s*\(\s*)['"]([^'"]+)['"]/g;

for (const file of files) {
  const name = relative(file);
  const source = await fs.readFile(file, 'utf8');
  sources.set(file, source);
  const imports = [];
  graph.set(file, imports);
  const shared = name.startsWith('shared/');
  const domain = name.startsWith('server/domain/');
  const foundation = name.startsWith('server/foundation/');
  const application = name.startsWith('server/application/');
  const backend = name.startsWith('server/') || name === 'server.mjs';
  const frontend = name.startsWith('public/');
  const desktop = name.startsWith('electron/');

  if (name.startsWith('public/core/')) assert.doesNotMatch(source, /\bdocument\s*\./, `${name} must not access the page`);
  if (application) assert.doesNotMatch(source, /['"]channel-bridge['"]/, `${name} must receive channel capabilities from bootstrap`);
  if (shared || domain) {
    assert.doesNotMatch(source, /\b(?:Buffer|process|document|window|localStorage)\s*\./, `${name} contains platform dependencies`);
  }
  for (const [, specifier] of source.matchAll(dependencyPattern)) {
    if (shared || domain) assert.ok(!specifier.startsWith('node:'), `${name} must stay platform independent`);
    if (foundation || application) assert.ok(!resourceImports.test(specifier), `${name} must receive external resources through injected ports`);
    if (!specifier.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), specifier.split(/[?#]/, 1)[0]);
    const imported = relative(target);
    imports.push(target);
    await assert.doesNotReject(fs.access(target), `${name} has missing import ${specifier}`);
    if (shared) assert.ok(imported.startsWith('shared/') || (name === 'shared/app-info.cjs' && imported === 'package.json'), `${name} must not import ${imported}`);
    if (backend || desktop) assert.ok(!imported.startsWith('public/'), `${name} must not import renderer code`);
    if (backend || frontend) assert.ok(!imported.startsWith('electron/'), `${name} must not import Electron code`);
    if (frontend) {
      assert.ok(imported.startsWith('public/') || imported.startsWith('shared/'), `${name} must use frontend modules or shared contracts`);
      const component = /^public\/components\/([^/]+)\//.exec(imported)?.[1];
      if (component && name !== 'public/components/index.js') {
        assert.ok(name.startsWith(`public/components/${component}/`), `${name} must use the registered interface for ${component}`);
      }
      // Transport and state never know the page; generic widgets never know a feature. The showcase is a demo page.
      const own = name.split('/')[1], used = imported.split('/')[1];
      if (own === 'core') assert.ok(imported.startsWith('shared/') || used === 'core', `${name} must stay independent of ${imported}`);
      if (own === 'ui' && name !== 'public/ui/showcase.js') assert.ok(imported.startsWith('shared/') || ['core', 'ui'].includes(used), `${name} must not depend on ${imported}`);
      if (own === 'features') assert.notEqual(used, 'components', `${name} must receive optional components through the app entry`);
      if (imported === 'public/components/index.js') assert.equal(name, 'public/app.js', 'Only the app entry loads optional components');
    }
    if (desktop && imported.startsWith('server/')) {
      assert.equal(name, 'electron/app-update.cjs', `${name} must access backend functionality through the desktop bridge or HTTP`);
      assert.equal(imported, 'server/infrastructure/system/app-update.cjs', 'Only the portable installer source is used by the desktop updater');
    }
  }
}
console.log('PASS: import graph, platform-independent rules, optional component isolation and Electron boundaries');

const visited = new Set(), visiting = new Set();
function checkCycles(file, trail = []) {
  if (visited.has(file)) return;
  assert.ok(!visiting.has(file), `circular dependency: ${[...trail, file].map(name => path.relative(root, name)).join(' -> ')}`);
  visiting.add(file);
  for (const target of graph.get(file) || []) checkCycles(target, [...trail, file]);
  visiting.delete(file); visited.add(file);
}
for (const file of graph.keys()) checkCycles(file);

// Features may build on each other in one direction only; app.js wires callbacks the other way.
const featureOf = file => /^public\/features\/([^/]+)\//.exec(relative(file))?.[1];
const features = new Map();
for (const [file, imports] of graph) {
  const own = featureOf(file);
  if (!own) continue;
  if (!features.has(own)) features.set(own, new Set());
  for (const used of imports.map(featureOf)) if (used && used !== own) features.get(own).add(used);
}
for (const start of features.keys()) {
  const reach = new Set(), queue = [...features.get(start)];
  for (const next of queue) if (!reach.has(next)) { reach.add(next); queue.push(...(features.get(next) || [])); }
  assert.ok(!reach.has(start), `feature ${start} depends on itself through ${[...reach].join(', ')}`);
}
const featureFolders = new Set(['composer', 'conversation', 'history', 'models', 'navigation', 'profiles', 'session', 'settings']);
for (const feature of features.keys()) assert.ok(featureFolders.has(feature), `unknown feature ${feature}`);
const frontendFolders = new Set(['core', 'features', 'ui', 'components']);
for (const file of files) {
  const [top, folder, rest] = relative(file).split('/');
  if (top === 'public' && rest) assert.ok(frontendFolders.has(folder), `public/${folder} is not a frontend layer`);
}
console.log('PASS: acyclic production imports and application/transport boundary');

// Layer directions are a contract, independent of the current directory names.
const serverRoot = path.join(root, 'server') + path.sep;
function layer(file) { return file.startsWith(serverRoot) ? path.relative(serverRoot, file).split(path.sep)[0] : null; }
const forbidden = {
  foundation: ['domain', 'infrastructure', 'application', 'transport', 'bootstrap'],
  domain: ['infrastructure', 'application', 'transport', 'bootstrap'],
  infrastructure: ['application', 'transport', 'bootstrap'],
  application: ['infrastructure', 'transport', 'bootstrap'],
  transport: ['infrastructure', 'application', 'bootstrap'],
};
for (const [file, imports] of graph) {
  const ownLayer = layer(file);
  if (ownLayer) assert.ok(ownLayer === 'bootstrap' || Object.hasOwn(forbidden, ownLayer), `unknown backend layer: ${ownLayer}`);
  for (const target of imports) assert.ok(!forbidden[ownLayer]?.includes(layer(target)), `${path.relative(root, file)} must not depend on ${path.relative(root, target)}`);
  const source = sources.get(file);
  if (ownLayer === 'application') {
    assert.doesNotMatch(source, /\b(?:req|res)\.(?:method|headers|writeHead|end|socket)\b/, 'application use cases must not operate HTTP objects');
    if (!file.includes('/state/')) assert.doesNotMatch(source, /\b(?:instances|conversations|sessions)\.(?:set|delete|clear)\(/, 'business collections must be changed by their state owner');
    assert.doesNotMatch(source, /entry\.events\.(?:push|splice|pop|shift|unshift|sort|reverse)\(/, 'history mutations must use the explicit history boundary');
  }
}
// Business groups and resource kinds are a closed list; optional components never reach into each other.
const backendFolders = {
  application: ['profiles', 'connections', 'sessions', 'tasks', 'queues', 'live', 'network', 'system', 'state'],
  infrastructure: ['persistence', 'providers', 'processes', 'durable-tasks', 'components', 'tools', 'network', 'rpc', 'events', 'files', 'logging', 'system'],
};
const componentOf = file => /^server\/infrastructure\/components\/([^/.]+)/.exec(relative(file))?.[1];
const family = name => name.replace(/-auth$/, '');
for (const [file, imports] of graph) {
  const [top, own, folder, rest] = relative(file).split('/');
  if (top === 'server' && rest && backendFolders[own]) assert.ok(backendFolders[own].includes(folder), `${relative(file)} is not in a known ${own} group`);
  assert.doesNotMatch(sources.get(file).trim(), /^export \* from '[^']+';?$/, `${relative(file)} only forwards another module`);
  const component = componentOf(file);
  for (const used of imports.map(componentOf)) {
    if (used && component && used !== 'shared') assert.equal(family(used), family(component), `${relative(file)} must not depend on component ${used}`);
    if (used && !component) assert.equal(own, 'bootstrap', `${relative(file)} must receive optional components through bootstrap`);
  }
}
const entry = await fs.readFile(path.join(root, 'server.mjs'), 'utf8');
assert.doesNotMatch(entry, /new Map\(|createServer\(|setInterval\(/, 'entry point only starts the assembled backend');
console.log('PASS: six backend layers, atomic resource boundaries, state ownership, explicit history mutations and minimal entry point');

// Context figures: the standard layer stays free of CLI names; CLI quirks live in adapters/.
assert.doesNotMatch((await fs.readFile(path.join(root, 'shared/policies/context-usage/common.js'), 'utf8')).replace(/^\/\/.*$/gm, ''), /kiro|codex|claude|deepseek|ccr/i, 'context standard layer must not name a CLI');
console.log('PASS: context standard layer is CLI independent');
