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
  ...['server.mjs', 'proxy-tools.mjs', 'runtimes.mjs', 'simulation.mjs'].map(name => path.join(root, name)),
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
  const backend = name.startsWith('server/') || name === 'server.mjs' || name === 'proxy-tools.mjs' || name === 'runtimes.mjs' || name === 'simulation.mjs';
  const frontend = name.startsWith('public/');
  const desktop = name.startsWith('electron/');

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
  const source = sources.get(file);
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
