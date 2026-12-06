import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createKiroLoginStorage({ instanceHome, agentEnv, agentDirectories }) {
  return function stageKiroLogin(id) {
    const home = instanceHome(id);
    const stage = fs.mkdtempSync(path.join(home, '.login-'));
    const cleanup = () => fs.rmSync(stage, { recursive: true, force: true });
    let env;
    try {
      env = agentEnv(stage);
      for (const dir of agentDirectories(env)) fs.mkdirSync(dir, { recursive: true });
    } catch (error) { cleanup(); throw error; }
    function commit() {
      // Only credentials are replaced; settings and conversations stay intact.
      const candidates = ['.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'];
      const relative = candidates.find(dir => fs.existsSync(path.join(stage, dir, 'data.sqlite3')));
      if (!relative) throw new Error('未找到登录数据，已保留旧登录');
      const source = new DatabaseSync(path.join(stage, relative, 'data.sqlite3'), { readOnly: true });
      let credentials;
      try { credentials = source.prepare('SELECT key, value FROM auth_kv').all(); } finally { source.close(); }
      if (!credentials.some(row => /token/i.test(row.key) && row.value)) throw new Error('未获得登录凭据，已保留旧登录');
      const targetPath = path.join(home, relative, 'data.sqlite3');
      fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
      // A table-only database cannot be opened by Kiro's migration runner.
      // For a new/incomplete account, retain the schema owned by the login CLI.
      let complete = false;
      if (fs.existsSync(targetPath)) {
        const existing = new DatabaseSync(targetPath, { readOnly: true });
        try { complete = !!existing.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='migrations'").get(); }
        finally { existing.close(); }
      }
      if (!complete) {
        const snapshot = path.join(stage, 'authenticated.sqlite3');
        const loggedIn = new DatabaseSync(path.join(stage, relative, 'data.sqlite3'));
        try { loggedIn.prepare('VACUUM INTO ?').run(snapshot); } finally { loggedIn.close(); }
        fs.chmodSync(snapshot, 0o600);
        fs.renameSync(snapshot, targetPath);
      }
      const target = new DatabaseSync(targetPath);
      try {
        target.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS auth_kv (key TEXT PRIMARY KEY, value TEXT); DELETE FROM auth_kv;');
        const insert = target.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
        for (const row of credentials) insert.run(row.key, row.value);
        target.exec('COMMIT');
      } catch (error) { target.exec('ROLLBACK'); throw error; } finally { target.close(); }
    }
    return { env, commit, cleanup };
  };
}
