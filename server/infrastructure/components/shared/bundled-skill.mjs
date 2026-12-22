import fs from 'node:fs';
import path from 'node:path';

const bundledDirectory = (ROOT, name) => ROOT ? path.join(ROOT, 'vendor', name) : '';

// Copies a bundled tool's documents to the data directory, so sessions keep a path that survives app updates.
export function publishBundledFiles({ ROOT = '', DATA, name, files = ['SKILL.md'] }) {
  const source = bundledDirectory(ROOT, name);
  if (!source || !fs.existsSync(source)) return;
  const target = path.join(DATA, name);
  try {
    for (const file of files) {
      const from = path.join(source, file), to = path.join(target, file);
      if (!fs.existsSync(from)) continue;
      const content = fs.readFileSync(from, 'utf8');
      if (fs.existsSync(to) && fs.readFileSync(to, 'utf8') === content) continue;
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(to, content, 'utf8');
    }
  } catch {
    // The bundled copy still serves as the contract.
  }
}

export function describeBundledTool({ ROOT = '', DATA, id, name, displayName, description }) {
  const homeDir = path.join(DATA, name);
  const candidates = [path.join(homeDir, 'SKILL.md'), ROOT && path.join(bundledDirectory(ROOT, name), 'SKILL.md')];
  const contractPath = candidates.find(file => file && fs.existsSync(file)) || '';
  return {
    id, name, displayName,
    path: fs.existsSync(homeDir) ? homeDir : path.dirname(contractPath || homeDir),
    description,
    contractPath,
    exists: Boolean(contractPath),
    builtin: true,
  };
}
