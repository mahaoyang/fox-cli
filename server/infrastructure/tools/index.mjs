import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_TOOL_DIRS = [
  '/home/ha/workspace/video-studio',
  '/home/ha/workspace/assets-downloader',
  '/home/ha/workspace/demo-recorder',
];

function findContractFile(dirPath) {
  for (const name of ['CONTRACT.md', 'SKILL.md', 'README.md']) {
    const full = path.join(dirPath, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return '';
}

function readSummary(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const text = fs.readFileSync(filePath, 'utf8').slice(0, 1500);
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      if (line.startsWith('---') || line.startsWith('```') || line.startsWith('>')) continue;
      const cleaned = line.replace(/[`*_]/g, '').trim();
      if (cleaned.length >= 6) return cleaned.slice(0, 100);
    }
    const heading = lines.find(l => l.startsWith('#'));
    return heading ? heading.replace(/^#+\s*/, '').trim().slice(0, 100) : '';
  } catch {
    return '';
  }
}

function hydrateTool(entry) {
  const dirPath = String(entry.path || '').trim();
  const exists = Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
  const contractPath = exists ? findContractFile(dirPath) : '';
  const description = entry.description || (contractPath ? readSummary(contractPath) : '');
  return {
    id: entry.id,
    name: entry.name || path.basename(dirPath) || 'tool',
    path: dirPath,
    description,
    contractPath,
    exists,
  };
}

export function createToolsService({ DATA }) {
  const storePath = path.join(DATA, 'tools.json');

  const saveRaw = (items) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify({ tools: items }, null, 2), 'utf8');
  };

  const loadRaw = () => {
    if (!fs.existsSync(storePath)) {
      const seeded = [];
      for (const dir of DEFAULT_TOOL_DIRS) {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          seeded.push({
            id: crypto.randomUUID(),
            name: path.basename(dir),
            path: dir,
            description: '',
          });
        }
      }
      if (seeded.length) saveRaw(seeded);
      return seeded;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return Array.isArray(parsed?.tools) ? parsed.tools : [];
    } catch {
      return [];
    }
  };

  const list = () => loadRaw().map(hydrateTool);

  const add = ({ path: inputPath, name, description } = {}) => {
    const rawPath = String(inputPath || '').trim();
    if (!rawPath) throw new Error('请输入工具目录路径');
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const items = loadRaw();
    const existing = items.find(t => path.resolve(t.path) === resolved);
    if (existing) {
      if (name && String(name).trim()) existing.name = String(name).trim();
      if (description !== undefined) existing.description = String(description).trim();
      saveRaw(items);
      return { tool: hydrateTool(existing), tools: items.map(hydrateTool) };
    }
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || path.basename(resolved),
      path: resolved,
      description: String(description || '').trim(),
    };
    items.push(entry);
    saveRaw(items);
    return { tool: hydrateTool(entry), tools: items.map(hydrateTool) };
  };

  const remove = (id) => {
    const items = loadRaw();
    const next = items.filter(t => t.id !== id);
    if (next.length === items.length) throw new Error('工具不存在');
    saveRaw(next);
    return { ok: true, tools: next.map(hydrateTool) };
  };

  return { list, add, remove };
}
