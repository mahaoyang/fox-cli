import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { normalizeDirectory } from './paths.mjs';
import { readJson, writeJson } from '../persistence/json.mjs';
import { agentEnv as defaultAgentEnv, agentDirectories } from '../processes/agent-env.mjs';

// All destructive workspace operations share this sandbox boundary.
export function createProfileStore(DATA, importingProfiles, agentEnv = defaultAgentEnv) {
  function instanceHome(id) { return path.join(DATA, 'profiles', id); }
  // Session directories live in one shared root, so switching a session to another
  // account never moves files: only the account that serves the session changes.
  const sharedWorkspace = path.join(DATA, 'workspace');
  // Profiles use this as their default CLI cwd. Recreate it if it was removed
  // externally; otherwise child_process reports a misleading ENOENT for the CLI.
  fs.mkdirSync(sharedWorkspace, { recursive: true, mode: 0o700 });
  function newWorkspace() { return path.join(sharedWorkspace, 'projects', randomUUID()); }
  function ensureProfile(id) {
    const home = instanceHome(id); fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const env = agentEnv(home);
    for (const dir of agentDirectories(env)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return env;
  }
  async function importProfile(source, id, provider = 'kiro') {
    if (provider === 'claude') throw new Error('请使用 Claude Code 终端命令登录');
    if (provider === 'antigravity') throw new Error('请使用 Antigravity 终端命令登录');
    importingProfiles.add(id);
    try {
    source = normalizeDirectory(source);
    await ensureImportDrive(source);
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) throw new Error(`导入目录不存在：${source}`);
    const home = instanceHome(id);
    if (provider === 'codex') {
      const root = fs.existsSync(path.join(source, 'config.toml')) || fs.existsSync(path.join(source, 'auth.json')) ? source : path.join(source, '.codex');
      fs.mkdirSync(path.join(home, '.codex'), { recursive: true, mode: 0o700 });
      const files = ['config.toml', 'auth.json', 'AGENTS.md', 'rules'];
      if (!files.some(file => fs.existsSync(path.join(root, file)))) throw new Error('目录中没有 Codex 配置，请选择用户目录或 .codex');
      for (const file of files) if (fs.existsSync(path.join(root, file))) {
        const src = path.join(root, file);
        if (fs.lstatSync(src).isSymbolicLink()) throw new Error('导入项不能是符号链接：' + file);
        await fs.promises.cp(src, path.join(home, '.codex', file), { recursive: true, filter: entry => {
          const stat = fs.lstatSync(entry);
          if (stat.isSymbolicLink()) return false;
          if (file !== 'rules' || entry === src) return true;
          return stat.isDirectory() || (stat.isFile() && entry.endsWith('.rules'));
        } });
      }
      return { loginImported: fs.existsSync(path.join(home, '.codex', 'auth.json')) };
    }
    const userRoot = path.basename(source) === '.kiro' ? path.dirname(source) : source;
    const entries = path.basename(source) === 'kiro-cli' ? [[source, '.local/share/kiro-cli']] : [['.kiro', '.kiro'], ['.config/kiro', '.config/kiro'], ['.local/share/kiro-cli', '.local/share/kiro-cli'], ['AppData/Local/kiro-cli', 'AppData/Local/kiro-cli'], ['AppData/Roaming/kiro-cli', 'AppData/Roaming/kiro-cli']].map(([a,b]) => [path.join(userRoot,a),b]);
    const found = entries.filter(([src]) => fs.existsSync(src));
    if (!found.length) throw new Error('目录中没有找到 Kiro 配置，请选择用户目录、.kiro 或 kiro-cli 数据目录');
    for (const [src, dest] of found) {
      const target = path.join(home, dest);
      await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.promises.cp(src, target, { recursive: true, filter: file => {
        const relative = path.relative(src, file);
        if (!relative) return true;
        const parts = relative.split(path.sep);
        if (parts.some(part => ['sessions', 'session-index', 'logs', 'memories', 'cache', 'run', 'run-receipts'].includes(part))) return false;
        if (/(-shm|\.lock)$/.test(file)) return false;
        // CLI data contains downloaded runtimes and bundles. Only its login/settings
        // database belongs in a new profile; keep WAL alongside it if present.
        if (dest.toLowerCase().endsWith('kiro-cli')) return parts.length === 1 && ['data.sqlite3', 'data.sqlite3-wal'].includes(parts[0]);
        return true;
      } });
    }
    return { loginImported: hasKiroLogin(home) };
    } finally { importingProfiles.delete(id); }
  }

  // One registry for every session directory (DATA/session-workspaces.json); sessions do not belong to an account home.
  const registryFile = path.join(DATA, 'session-workspaces.json');
  function sessionRegistry() { return readJson(registryFile, {}); }
  function saveSessionRegistry(registry) { writeJson(registryFile, registry); }
  // Projects own directories; multiple conversations may share one project.
  // Configuration, the workspace root, and all external paths are outside this area.
  function managedWorkspace(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
    const target = path.resolve(cwd);
    const roots = [path.resolve(sharedWorkspace, 'projects')];
    const inside = roots.some(root => {
      const relative = path.relative(root, target);
      return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    });
    if (!inside) return false;
    // Resolve the nearest existing ancestor too, so missing paths cannot bypass links.
    try {
      let ancestor = target;
      while (!fs.existsSync(ancestor)) {
        if (fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
        ancestor = path.dirname(ancestor);
      }
      return path.relative(fs.realpathSync(ancestor), ancestor) === '';
    } catch { return false; }
  }
  function restoreWorkspace(cwd) {
    if (!cwd) return false;
    const current = fs.statSync(cwd, { throwIfNoEntry: false });
    if (current?.isDirectory()) return false;
    if (current) throw new Error('工作目录路径已被文件占用：' + cwd);
    const generated = path.dirname(cwd) === path.join(sharedWorkspace, 'projects')
      && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(path.basename(cwd));
    if (!generated || !managedWorkspace(cwd)) {
      throw new Error('工作目录不存在或路径已改变，请恢复目录后重试：' + cwd);
    }
    return fs.mkdirSync(cwd, { recursive: true, mode: 0o700 }) !== undefined;
  }
  function cleanupWorkspace(sessionId, cwd) {
    if (!managedWorkspace(cwd)) throw new Error('管理区域外的目录禁止删除');
    fs.rmSync(cwd, { recursive: true, force: true });
    const registry = sessionRegistry(); delete registry[sessionId]; saveSessionRegistry(registry);
    return true;
  }


  function discardProfile(id) {
    fs.rmSync(instanceHome(id), { recursive: true, force: true });
  }
  function profileHomeExists(id) {
    return fs.existsSync(instanceHome(id));
  }
  function safeDirectory(directory) {
    return !fs.existsSync(directory) || (!fs.lstatSync(directory).isSymbolicLink() && fs.realpathSync(directory) === path.resolve(directory));
  }
  function hasSafeProfileHome(id) {
    return safeDirectory(instanceHome(id));
  }
  function listProfileHomes() {
    const root = path.join(DATA, 'profiles');
    if (!safeDirectory(root)) throw new Error('配置目录路径已改变，未清理');
    return fs.existsSync(root) ? fs.readdirSync(root) : [];
  }
  async function copyImportedCredentials(stagingId, id, provider) {
    const entries = provider === 'codex' ? ['.codex'] : ['.kiro', '.config/kiro', '.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'];
    for (const entry of entries) {
      const source = path.join(instanceHome(stagingId), entry);
      if (!fs.existsSync(source)) continue;
      const target = path.join(instanceHome(id), entry);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.cp(source, target, { recursive: true });
    }
  }
  async function deleteProfileHome(id) {
    if (!hasSafeProfileHome(id)) throw new Error('配置目录路径已改变，禁止删除');
    await fs.promises.rm(instanceHome(id), { recursive: true, force: true });
  }
  async function deleteManagedProject(directory) {
    if (!managedWorkspace(directory)) throw new Error('管理区域外的目录禁止删除');
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
  const profileFiles = { discardProfile, profileHomeExists, hasSafeProfileHome, listProfileHomes, copyImportedCredentials, deleteProfileHome, deleteManagedProject };
  return { profileFiles, instanceHome, sharedWorkspace, restoreWorkspace, newWorkspace, ensureProfile, importProfile, sessionRegistry, saveSessionRegistry, managedWorkspace, cleanupWorkspace };
}

// The Kiro IDE's ~/.kiro folder is not the Kiro CLI account database. Only
// report an imported login when the copied CLI database actually has a token.
function hasKiroLogin(home) {
  for (const relative of ['.local/share/kiro-cli/data.sqlite3', 'AppData/Local/kiro-cli/data.sqlite3', 'AppData/Roaming/kiro-cli/data.sqlite3']) {
    const file = path.join(home, relative);
    if (!fs.existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      if (db.prepare("SELECT 1 FROM auth_kv WHERE lower(key) LIKE '%token%' AND value <> '' LIMIT 1").get()) return true;
    } catch { /* Old, incomplete, or platform-specific database; don't claim login was imported. */ }
    finally { db?.close(); }
  }
  return false;
}

// WSL can expose Windows drives after startup (removable and secondary drives).
// Mount only the requested drive, never interpolate a user path into a shell.
const mountingDrives = new Map();
async function ensureImportDrive(source) {
  if (process.platform !== 'linux' || !process.env.WSL_DISTRO_NAME) return;
  const drive = source.match(/^\/mnt\/([a-z])(?:\/|$)/i)?.[1]?.toLowerCase();
  if (!drive || fs.existsSync(source)) return;
  const mountpoint = `/mnt/${drive}`;
  const mounts = await fs.promises.readFile('/proc/mounts', 'utf8');
  const mounted = mounts.split('\n').some(line => line.split(' ')[1] === mountpoint);
  let stale = false;
  if (mounted) {
    try { await fs.promises.stat(mountpoint); return; }
    catch (error) {
      if (!['ENODEV', 'EIO', 'ENOTCONN', 'ESTALE'].includes(error.code)) throw error;
      stale = true;
    }
  }
  if (mountingDrives.has(drive)) return mountingDrives.get(drive);
  const task = (async () => {
  try {
    const run = promisify(execFile);
    const wsl = '/mnt/c/Windows/System32/wsl.exe';
    const args = ['--distribution', process.env.WSL_DISTRO_NAME, '--user', 'root', '--exec'];
    if (stale) await run(wsl, [...args, 'umount', mountpoint], { timeout: 15000 });
    await run(wsl, [...args, 'mkdir', '-p', mountpoint], { timeout: 15000 });
    await run(wsl, [...args, 'mount', '-t', 'drvfs', `${drive.toUpperCase()}:`, mountpoint], { timeout: 15000 });
  } catch {
    // Another request or WSL may have mounted the drive in the meantime.
    const current = await fs.promises.readFile('/proc/mounts', 'utf8');
    if (current.split('\n').some(line => line.split(' ')[1] === mountpoint)) return;
    throw new Error(`无法挂载 Windows ${drive.toUpperCase()} 盘，请先在 Windows 中确认 U 盘可访问，再重试导入`);
  }
  })();
  mountingDrives.set(drive, task);
  try { await task; } finally { mountingDrives.delete(drive); }
}
