import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function findContractFile(dirPath) {
  for (const name of ['CONTRACT.md', 'SKILL.md', 'README.md']) {
    const full = path.join(dirPath, name);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (stat?.isFile()) return { path: full, revision: `${stat.mtimeMs}:${stat.size}` };
  }
  return null;
}

function readSummary(filePath) {
  if (!filePath) return '';
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const bytes = Buffer.alloc(6000);
    const size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    const text = bytes.toString('utf8', 0, size).slice(0, 1500);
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
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function hydrateTool(entry, labels, descriptions) {
  const dirPath = String(entry.path || '').trim();
  const exists = Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
  const contract = exists ? findContractFile(dirPath) : null;
  const contractPath = contract?.path || '';
  const description = entry.description || descriptions[path.basename(dirPath)] || (contractPath ? readSummary(contractPath) : '');
  const baseName = dirPath ? path.basename(dirPath) : '';
  const name = entry.name || baseName || 'tool';
  const displayName = labels[name.toLowerCase()] || labels[baseName.toLowerCase()] || name;
  return {
    id: entry.id,
    name,
    displayName,
    path: dirPath,
    description,
    contractPath,
    contractRevision: contract?.revision,
    exists,
  };
}

export function createToolsService({ DATA, components = [], defaultDirectories = [], labels = {}, descriptions = {} }) {
  const storePath = path.join(DATA, 'tools.json');

  const saveStore = ({ tools, defaultTools }) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const cleanDefaults = Array.isArray(defaultTools)
      ? [...new Set(defaultTools.map(id => String(id || '').trim()).filter(Boolean))]
      : [];
    fs.writeFileSync(storePath, JSON.stringify({ tools, defaultTools: cleanDefaults }, null, 2), 'utf8');
  };

  const loadStore = () => {
    if (!fs.existsSync(storePath)) {
      const seeded = [];
      for (const dir of defaultDirectories) {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          seeded.push({
            id: crypto.randomUUID(),
            name: path.basename(dir),
            path: dir,
            description: '',
          });
        }
      }
      if (seeded.length) saveStore({ tools: seeded, defaultTools: [] });
      return { tools: seeded, defaultTools: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      const tools = Array.isArray(parsed?.tools) ? parsed.tools : [];
      const defaultTools = Array.isArray(parsed?.defaultTools)
        ? [...new Set(parsed.defaultTools.map(id => String(id || '').trim()).filter(Boolean))]
        : [];
      return { tools, defaultTools };
    } catch {
      return { tools: [], defaultTools: [] };
    }
  };

  const describeLocalTool = entry => hydrateTool(entry, labels, descriptions);
  const list = ids => {
    const store = loadStore();
    const selected = ids === undefined ? null : new Set(ids);
    const defaultSet = new Set(store.defaultTools);
    const builtin = components.flatMap(component => {
      if (selected && !selected.has(component.id)) return [];
      try {
        const tool = component.describe();
        return tool ? [tool] : [];
      } catch {
        return [];
      }
    });
    return [...builtin, ...store.tools.filter(tool => !selected || selected.has(tool.id)).map(describeLocalTool)]
      .map(tool => ({ ...tool, defaultEnabled: defaultSet.has(tool.id) }));
  };

  const defaultIds = tools => tools.filter(tool => tool.defaultEnabled && tool.exists !== false).map(tool => tool.id);
  const getDefaultTools = (tools = list()) => defaultIds(tools);

  const setDefaultTools = ({ id, enabled, toolIds } = {}) => {
    const store = loadStore();
    let nextDefaults;
    if (Array.isArray(toolIds)) {
      nextDefaults = [...new Set(toolIds.map(v => String(v || '').trim()).filter(Boolean))];
    } else {
      const targetId = String(id || '').trim();
      if (!targetId) throw new Error('缺少工具 ID');
      const set = new Set(store.defaultTools);
      if (enabled) set.add(targetId);
      else set.delete(targetId);
      nextDefaults = [...set];
    }
    saveStore({ tools: store.tools, defaultTools: nextDefaults });
    const tools = list();
    return { ok: true, defaultTools: defaultIds(tools), tools };
  };

  const add = ({ path: inputPath, name, description } = {}) => {
    const rawPath = String(inputPath || '').trim();
    if (!rawPath) throw new Error('请输入工具目录路径');
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const store = loadStore();
    const items = store.tools;
    const existing = items.find(t => path.resolve(t.path) === resolved);
    if (existing) {
      if (name && String(name).trim()) existing.name = String(name).trim();
      if (description !== undefined) existing.description = String(description).trim();
      saveStore({ tools: items, defaultTools: store.defaultTools });
      return { tool: describeLocalTool(existing), tools: list() };
    }
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || path.basename(resolved),
      path: resolved,
      description: String(description || '').trim(),
    };
    items.push(entry);
    saveStore({ tools: items, defaultTools: store.defaultTools });
    return { tool: describeLocalTool(entry), tools: list() };
  };

  const remove = (id) => {
    if (String(id || '').startsWith('builtin:')) {
      throw new Error('内置工具不可删除');
    }
    const store = loadStore();
    const next = store.tools.filter(t => t.id !== id);
    if (next.length === store.tools.length) throw new Error('工具不存在');
    const nextDefaults = store.defaultTools.filter(toolId => toolId !== id);
    saveStore({ tools: next, defaultTools: nextDefaults });
    return { ok: true, tools: list() };
  };

  return {
    list,
    getDefaultTools,
    setDefaultTools,
    add,
    remove,
  };
}
