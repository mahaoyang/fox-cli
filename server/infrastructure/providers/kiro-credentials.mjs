import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const kiroDatabases = ['.local/share/kiro-cli/data.sqlite3', 'AppData/Local/kiro-cli/data.sqlite3', 'AppData/Roaming/kiro-cli/data.sqlite3'];

// Let the installed CLI own its schema and migration versions. Creating auth_kv
// ourselves makes its first migration fail with "table already exists".
export async function restoreKiroCredentials(home, credentials, initialize) {
  if (!credentials.length) return;
  if (!initialize) throw new Error('恢复 Kiro 登录需要先初始化 CLI 数据库');
  const stage = fs.mkdtempSync(path.join(home, '.credentials-'));
  try {
    await initialize(stage);
    const relative = kiroDatabases.find(name => fs.existsSync(path.join(stage, name)));
    if (!relative) throw new Error('Kiro 未生成登录数据库');
    const file = path.join(stage, relative);
    const db = new DatabaseSync(file);
    try {
      if (!db.prepare('SELECT 1 FROM migrations LIMIT 1').get()) throw new Error('Kiro 登录数据库尚未完成初始化');
      db.exec('BEGIN IMMEDIATE; DELETE FROM auth_kv;');
      const insert = db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
      for (const row of credentials) insert.run(row.key, row.value);
      db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    } finally { db.close(); }
    const target = path.join(home, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.chmodSync(file, 0o600);
    fs.renameSync(file, target);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
