import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createProjectStorage } from '../files/projects.mjs';
import { readJson } from '../persistence/json.mjs';
import { STALE_MS, VERSION, terminal } from './protocol.mjs';
import { syncDirectory, writeAtomic } from '../persistence/atomic-file.mjs';

const implementation = fileURLToPath(new URL('.', import.meta.url));
const RETENTION_MS = 7 * 86400000;
const MAX_ACTIVE_PER_SESSION = 16;
export function createDurableTaskStore(data) {
  if (process.platform !== 'linux') return;
  let boot;
  try { boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); }
  catch { return; }
  const environment = process.env.WSL_DISTRO_NAME || 'Linux';
  const environmentKey = createHash('sha256').update(`${process.getuid()}:${environment}`).digest('hex').slice(0, 24);
  const root = path.join(data, 'background-work', environmentKey);
  const records = new Map(), byOwner = new Map(), finished = new Set();
  const { isReferenced } = createProjectStorage(data);
  let indexed = false, runtimeReady, workerScript;
  const directory = id => path.join(root, id);
  const recordFile = id => path.join(directory(id), 'task.json');
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const scopeOf = (profileId, sessionId) => JSON.stringify([profileId, sessionId]);

  function remember(record) {
    records.set(record.id, record);
    if (!byOwner.has(record.owner)) byOwner.set(record.owner, []);
    byOwner.get(record.owner).push(record);
  }

  function index() {
    if (indexed) return;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const file of fs.readdirSync(root, { withFileTypes: true })) {
      if (!file.isDirectory() || !/^[a-f0-9]{64}$/.test(file.name)) continue;
      const record = readJson(recordFile(file.name), null);
      if (record?.id === file.name) remember(record);
    }
    indexed = true;
  }

  function status(record) {
    if (record.version !== VERSION) return { status: 'unknown', updatedAt: record.acceptedAt };
    let state;
    try { state = readJson(path.join(directory(record.id), 'state.json'), null); }
    catch { return { status: 'unknown', updatedAt: record.acceptedAt }; }
    const trusted = state?.version === VERSION && state.hostId === record.hostId;
    if (trusted && terminal(state.status)) return state;
    if (record.boot !== boot) return { status: 'interrupted', updatedAt: record.acceptedAt };
    const updatedAt = trusted ? state.updatedAt : record.acceptedAt;
    if (Date.now() - updatedAt > STALE_MS) {
      if (trusted && Number.isSafeInteger(state.group) && state.group > 1) {
        // Observe only. A group ID from disk is never a signal target for stop.
        try { process.kill(-state.group, 0); }
        catch (error) { if (error.code === 'ESRCH') return { status: 'interrupted', updatedAt }; }
      }
      return { status: 'unknown', updatedAt };
    }
    const stopping = fs.existsSync(path.join(directory(record.id), 'stop'));
    return { status: stopping ? 'stopping' : trusted ? state.status : 'accepted', updatedAt };
  }

  function project(record, state = status(record)) {
    const canStop = !terminal(state.status) && state.status !== 'unknown' && state.status !== 'stopping';
    return {
      toolCallId: 'fox-durable:' + record.id,
      title: record.title, source: record.source, kind: record.kind, status: state.status,
      durable: true, environment, exitCode: state.code, signal: state.signal,
      actions: canStop ? ['output', 'stop'] : ['output'],
    };
  }

  function cleanup() {
    index();
    for (const [id, record] of records) {
      if (Date.now() - record.acceptedAt < RETENTION_MS) continue;
      const state = status(record);
      if (!terminal(state.status) || Date.now() - state.updatedAt < RETENTION_MS) continue;
      // Keep the compact receipt so retries can never resurrect a finished job.
      if (!fs.existsSync(path.join(directory(id), 'output'))) continue;
      fs.rmSync(path.join(directory(id), 'output'), { force: true });
    }
  }

  function requestStop(id) {
    fs.closeSync(fs.openSync(path.join(directory(id), 'stop'), 'a', 0o600));
  }

  function prepareWorker() {
    if (workerScript) return workerScript;
    // Keep the relative module layout in the detached worker snapshot.
    const files = ['durable-tasks/worker.mjs', 'durable-tasks/protocol.mjs', 'persistence/atomic-file.mjs'];
    const sources = files.map(name => [name, fs.readFileSync(path.join(implementation, '..', name))]);
    const hash = createHash('sha256');
    for (const [, source] of sources) hash.update(source);
    const worker = path.join(root, `worker-v${VERSION}-${hash.digest('hex').slice(0, 16)}`);
    fs.mkdirSync(worker, { recursive: true, mode: 0o700 });
    for (const [file, source] of sources) {
      const target = path.join(worker, file);
      if (!fs.existsSync(target)) {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        writeAtomic(target, source);
      }
    }
    workerScript = path.join(worker, 'durable-tasks', 'worker.mjs');
    return workerScript;
  }

  async function copyRuntime() {
    // The shipped WSL Node lives in the Windows install directory. Keep a
    // versioned copy on the Linux filesystem so a worker holds no installer file open.
    if (!process.env.WSL_DISTRO_NAME && !process.execPath.startsWith('/mnt/')) return process.execPath;
    const bin = path.join(root, 'runtime', process.version);
    await fsp.mkdir(bin, { recursive: true, mode: 0o700 });
    const node = path.join(bin, 'node');
    if (!fs.existsSync(node)) {
      const temporary = node + '.tmp';
      await fsp.copyFile(process.execPath, temporary);
      await fsp.chmod(temporary, 0o700);
      await fsp.rename(temporary, node);
    }
    return node;
  }

  return {
    cleanup,
    prepareRuntime() {
      return runtimeReady ||= copyRuntime().catch(error => { runtimeReady = undefined; throw error; });
    },
    submit(scope, declaration, env, runtime) {
      index();
      const { requestId, kind, title, command, args } = declaration;
      const owner = scopeOf(scope.profileId, scope.sessionId);
      const id = digest([owner, requestId]);
      const fingerprint = digest([scope.toolId, scope.cwd, kind, title, command, args]);
      const previous = records.get(id);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error('同一 requestId 已用于其他任务');
        return project(previous);
      }
      if ((byOwner.get(owner) || []).filter(record => !terminal(status(record).status)).length >= MAX_ACTIVE_PER_SESSION) {
        throw new Error('当前会话的后台任务已满，请先处理现有任务');
      }
      const worker = prepareWorker();
      const record = { version: VERSION, id, fingerprint, owner, profileId: scope.profileId, cwd: fs.realpathSync(scope.cwd),
        source: scope.source, kind, title, boot, hostId: randomUUID(), acceptedAt: Date.now() };
      fs.mkdirSync(directory(id), { mode: 0o700, recursive: true });
      writeAtomic(recordFile(id), JSON.stringify(record), true);
      syncDirectory(root);
      remember(record);
      const markSpawnFailure = error => {
        try {
          writeAtomic(path.join(directory(id), 'state.json'), JSON.stringify({
            version: VERSION, hostId: record.hostId, status: 'failed', updatedAt: Date.now(), signal: error.code || null,
          }), true);
        } catch (writeError) { console.error('Cannot save failed background start:', writeError.message); }
      };
      try {
        const child = spawn(runtime, [worker, directory(id), record.hostId, String(process.pid)],
          { detached: true, env: { PATH: env.PATH, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'ignore', 'ignore'] });
        child.once('error', markSpawnFailure);
        child.stdin.on('error', () => {}); // The receipt remains authoritative if delivery is uncertain.
        child.stdin.end(JSON.stringify({ command, args, env }));
        child.unref();
      } catch (error) { markSpawnFailure(error); }
      return project(record);
    },
    list(profileId, sessionId, { activeOnly = false } = {}) {
      index();
      const owner = scopeOf(profileId, sessionId);
      return [...(byOwner.get(owner) || [])].sort((a, b) => b.acceptedAt - a.acceptedAt).flatMap(record => {
        if (activeOnly && finished.has(record.id)) return [];
        const state = status(record);
        if (activeOnly && (terminal(state.status) || state.status === 'unknown')) return [];
        return !terminal(state.status) || Date.now() - state.updatedAt < RETENTION_MS ? [project(record, state)] : [];
      });
    },
    // Polled for every session tab: a finished record is never read again.
    isActive(profileId, sessionId) {
      index();
      return (byOwner.get(scopeOf(profileId, sessionId)) || []).some(record => {
        if (finished.has(record.id)) return false;
        const state = status(record).status;
        if (terminal(state)) finished.add(record.id);
        return !terminal(state) && state !== 'unknown';
      });
    },
    operate(profileId, sessionId, toolCallId, action) {
      index();
      const id = toolCallId.slice('fox-durable:'.length);
      const record = records.get(id);
      if (!record || record.owner !== scopeOf(profileId, sessionId)) return;
      if (action === 'output') {
        try { return { output: fs.readFileSync(path.join(directory(id), 'output'), 'utf8') }; }
        catch (error) { if (error.code !== 'ENOENT') throw error; return { output: '' }; }
      }
      const state = status(record);
      if (state.status === 'unknown') return;
      if (!terminal(state.status)) requestStop(id);
      return { requested: !terminal(state.status) };
    },
    blocks({ profileId, sessionId, cwd }) {
      index();
      const owner = sessionId && scopeOf(profileId, sessionId);
      const target = cwd && (fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd));
      return [...records.values()].some(record =>
        (target ? isReferenced(target, [record.cwd]) : owner ? record.owner === owner : record.profileId === profileId) &&
        !terminal(status(record).status));
    },
  };
}
