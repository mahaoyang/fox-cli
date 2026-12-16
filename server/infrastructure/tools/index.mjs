import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJson } from '../persistence/json.mjs';

const contractNames = ['CONTRACT.md', 'SKILL.md', 'README.md'];
function findContractFile(dirPath) {
  for (const name of contractNames) {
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
    return summary(text);
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function summary(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    if (line.startsWith('---') || line.startsWith('```') || line.startsWith('>')) continue;
    const cleaned = line.replace(/[`*_]/g, '').trim();
    if (cleaned.length >= 6) return cleaned.slice(0, 100);
  }
  const heading = lines.find(l => l.startsWith('#'));
  return heading ? heading.replace(/^#+\s*/, '').trim().slice(0, 100) : '';
}

// Mounted directories may be on another filesystem. Never block the ACP
// receive loop on their metadata or contract contents during a turn.
async function promptTool(entry, labels, descriptions) {
  const dir = String(entry.path || '').trim();
  const stat = async file => fs.promises.stat(file).catch(error => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  });
  const exists = Boolean(dir && (await stat(dir))?.isDirectory());
  let contract, description = '';
  if (exists) for (const name of contractNames) {
    const file = path.join(dir, name);
    const info = await stat(file);
    if (!info?.isFile()) continue;
    contract = { path: file, revision: `${info.mtimeMs}:${info.size}` };
    if (!entry.description && !descriptions[path.basename(dir)]) {
      let handle;
      try {
        handle = await fs.promises.open(file, 'r');
        const { buffer, bytesRead } = await handle.read({ length: 6000 });
        description = summary(buffer.toString('utf8', 0, bytesRead).slice(0, 1500));
      } catch { /* Optional description. */ }
      finally { await handle?.close(); }
    }
    break;
  }
  return formatTool(entry, labels, descriptions, dir, exists, contract, description);
}

function hydrateTool(entry, labels, descriptions) {
  const dirPath = String(entry.path || '').trim();
  const exists = Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
  const contract = exists ? findContractFile(dirPath) : null;
  return formatTool(entry, labels, descriptions, dirPath, exists, contract);
}

function formatTool(entry, labels, descriptions, dirPath, exists, contract, hint) {
  const contractPath = contract?.path || '';
  const description = entry.description || descriptions[path.basename(dirPath)] || (hint ?? readSummary(contractPath));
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

  function normalizeStore(parsed) {
    const tools = Array.isArray(parsed?.tools) ? parsed.tools.filter(tool => tool && typeof tool === 'object') : [];
    const defaultTools = Array.isArray(parsed?.defaultTools)
      ? [...new Set(parsed.defaultTools.map(id => String(id || '').trim()).filter(Boolean))]
      : [];
    // Apply newly introduced defaults once, preserving explicit opt-outs across upgrades.
    const knownDefaults = new Set(Array.isArray(parsed?.knownDefaults) ? parsed.knownDefaults : []);
    for (const { id, defaultEnabled } of components) {
      if (!defaultEnabled || knownDefaults.has(id)) continue;
      knownDefaults.add(id);
      if (!defaultTools.includes(id)) defaultTools.push(id);
    }
    return { tools, defaultTools, knownDefaults: [...knownDefaults] };
  }

  const saveStore = store => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    writeJson(storePath, normalizeStore(store));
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
      return normalizeStore({ tools: seeded });
    }
    try {
      return normalizeStore(JSON.parse(fs.readFileSync(storePath, 'utf8')));
    } catch {
      return normalizeStore({});
    }
  };

  const describeLocalTool = entry => hydrateTool(entry, labels, descriptions);
  const select = (store, ids) => {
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
    const local = store.tools.filter(tool => !selected || selected.has(tool.id));
    return { local, combine: tools => [...builtin, ...tools].map(tool => ({ ...tool, defaultEnabled: defaultSet.has(tool.id) })) };
  };
  const list = ids => {
    const { local, combine } = select(loadStore(), ids);
    return combine(local.map(describeLocalTool));
  };
  async function listForPrompt(ids) {
    let store;
    try { store = JSON.parse(await fs.promises.readFile(storePath, 'utf8')); }
    catch (error) {
      if (error instanceof SyntaxError) store = {};
      else if (error.code === 'ENOENT') store = defaultDirectories.length ? loadStore() : {};
      else throw error;
    }
    const { local, combine } = select(normalizeStore(store), ids);
    return combine(await Promise.all(local.map(entry => promptTool(entry, labels, descriptions))));
  }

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
    saveStore({ ...store, defaultTools: nextDefaults });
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
      saveStore(store);
      return { tool: describeLocalTool(existing), tools: list() };
    }
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || path.basename(resolved),
      path: resolved,
      description: String(description || '').trim(),
    };
    items.push(entry);
    saveStore(store);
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
    saveStore({ ...store, tools: next, defaultTools: nextDefaults });
    return { ok: true, tools: list() };
  };

  return {
    list, listForPrompt,
    getDefaultTools,
    setDefaultTools,
    add,
    remove,
  };
}
