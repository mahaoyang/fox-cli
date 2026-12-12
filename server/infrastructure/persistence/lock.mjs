import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const occupied = '配置数据正由另一后端使用，请先关闭网页后端或已运行的桌面版';

function identity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') {
    try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; }
  }
  try { process.kill(pid, 0); return String(pid); }
  catch (error) { if (error.code === 'ESRCH') return null; throw error; }
}

// Keep this separate from the session database: the transaction is held for
// the backend lifetime, and SQLite releases its OS lock on process death.
export function lockStore(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(directory, 'backend-lock.sqlite'));
  const legacy = path.join(directory, 'backend.lock');
  try {
    try { db.exec('BEGIN EXCLUSIVE'); }
    catch (error) {
      if (error.errcode === 5 || error.errcode === 6) throw new Error(occupied, { cause: error });
      throw error;
    }

    // Older backends use this marker. Refuse to start alongside a live one,
    // and publish our marker before allowing any access to the store.
    let previous;
    try { previous = JSON.parse(fs.readFileSync(legacy, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('无法读取旧版存储锁 backend.lock', { cause: error }); }
    if (previous) {
      // Win32 and WSL may see the same files while using independent SQLite
      // locks and PID namespaces. Only the owning platform can recover its marker.
      if (previous.platform && previous.platform !== process.platform) {
        throw new Error(occupied + '。检测到另一系统环境留下的锁，请先在原环境中启动并正常退出');
      }
      const current = identity(previous.pid);
      if (current !== null && (current === previous.identity || current === String(previous.pid))) throw new Error(occupied);
      fs.rmSync(legacy, { force: true });
    }
    const marker = JSON.stringify({ pid: process.pid, identity: identity(process.pid), platform: process.platform });
    const temporary = `${legacy}.${randomUUID()}.new`;
    try {
      fs.writeFileSync(temporary, marker, { flag: 'wx', mode: 0o600 });
      // Publish the complete record without replacing a legacy peer's lock.
      fs.linkSync(temporary, legacy);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(occupied, { cause: error });
      throw error;
    } finally {
      try { fs.rmSync(temporary, { force: true }); } catch {}
    }
    process.once('exit', () => {
      try { if (fs.readFileSync(legacy, 'utf8') === marker) fs.unlinkSync(legacy); }
      catch {}
      finally { db.close(); }
    });
  } catch (error) {
    db.close();
    throw error;
  }
}
