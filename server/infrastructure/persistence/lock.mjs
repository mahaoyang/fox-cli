import fs from 'node:fs';
import path from 'node:path';

// A browser backend and the desktop backend must never write the same store.
export function lockStore(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'backend.lock');
  const identity = pid => {
    if (process.platform === 'win32') { try { process.kill(pid, 0); return String(pid); } catch { return null; } }
    try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; }
    catch { return null; }
  };
  const record = { pid: process.pid, identity: identity(process.pid) };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      process.once('exit', () => {
        try { const current = JSON.parse(fs.readFileSync(file, 'utf8')); if (current.pid === record.pid && current.identity === record.identity) fs.unlinkSync(file); } catch {}
      });
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let previous;
      try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('存储锁无效，请确认其他后端已退出后移除 backend.lock'); }
      if (identity(previous.pid) !== null && identity(previous.pid) === previous.identity) throw new Error('配置数据正由另一后端使用，请先关闭网页后端或已运行的桌面版');
      fs.unlinkSync(file);
    }
  }
  throw new Error('无法取得配置存储锁');
}
