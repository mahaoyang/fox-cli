import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve('public/ui');
const html = await fs.readFile('public/index.html', 'utf8');
assert.deepEqual([...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]), ['/ui/index.css']);
const visited = new Set(), keyframes = new Set();
async function visit(file, ancestors = []) {
  assert.ok(!ancestors.includes(file), `Circular CSS import: ${file}`);
  if (visited.has(file)) return;
  visited.add(file);
  const css = await fs.readFile(file, 'utf8');
  assert.ok(!/:\s*;/.test(css), `Empty declaration in ${file}`);
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(code.split('{').length, code.split('}').length, `Unbalanced braces in ${file}`);
  for (const [, name] of code.matchAll(/@keyframes\s+([\w-]+)/g)) keyframes.add(name);
  for (const match of css.matchAll(/@import url\(['"](.+?)['"]\);/g)) {
    const resolved = path.resolve(path.dirname(file), match[1]);
    assert.ok(resolved.startsWith(root + path.sep), 'Stylesheet imports stay inside the UI module');
    await visit(resolved, [...ancestors, file]);
  }
  if (!['palette.css', 'colors.css'].includes(path.basename(file))) {
    assert.ok(!/#[\da-f]{3,8}(?![\w-])|\brgba?\(|\boklch\(/i.test(css), `Raw color outside color system: ${file}`);
  }
}
await visit(path.join(root, 'index.css'));
for (const module of ['colors','sizes','primitives','controls','layout','navigation','dialogs','history','composer','transcript','attachments','hover']) {
  assert.ok(visited.has(path.join(root, module + '.css')), `${module} is included in the real entry`);
}
assert.ok(keyframes.has('history-breathe'), 'history loading keeps its animation');
for (const old of ['styles.css','finpri.css','theme-colors.css','welcome.css','ui/polish.css']) {
  await assert.rejects(fs.access(path.resolve('public', old)), {code:'ENOENT'});
}
console.log('UI entry, import graph, color boundaries and removed duplicate entries PASS');
