import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve(new URL('..', import.meta.url).pathname);
async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : /\.(?:js|mjs|cjs)$/.test(entry.name) ? [path.join(directory, entry.name)] : []))).flat();
}
const files = [path.join(root, 'server.mjs'), path.join(root, 'proxy-tools.mjs'), ...(await Promise.all(['server', 'shared', 'public'].map(dir => walk(path.join(root, dir))))).flat()].filter(file => !file.includes('/vendor/'));
for (const file of files) {
  const source = await fs.readFile(file, 'utf8');
  for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\()\s*['"]([^'"]+)['"]/g)) {
    if (!specifier.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), specifier);
    await assert.doesNotReject(fs.access(target), `${path.relative(root, file)} has missing import ${specifier}`);
    if (file.includes('/server/') || file.endsWith('/server.mjs') || file.endsWith('/proxy-tools.mjs')) assert.ok(!target.startsWith(path.join(root, 'public') + path.sep), 'backend must not depend on frontend');
    if (file.includes('/shared/')) assert.ok(target.startsWith(path.join(root, 'shared') + path.sep), 'shared policies cannot depend on an application');
    if (file.includes('/public/')) assert.ok(!target.startsWith(path.join(root, 'server') + path.sep), 'frontend must use transport contracts');
  }
  if (file.includes('/shared/policies/')) assert.doesNotMatch(source, /\b(?:document|window|localStorage)\s*\./, 'shared policy must not access browser state');
}
console.log('PASS: production import graph, shared pure policies and frontend/backend boundaries');
