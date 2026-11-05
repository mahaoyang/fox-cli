import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const kiroDatabases = ['.local/share/kiro-cli/data.sqlite3', 'AppData/Local/kiro-cli/data.sqlite3', 'AppData/Roaming/kiro-cli/data.sqlite3'];
const pendingCredentials = '.fox-cli/kiro-credentials.pending.json';

// Let the installed CLI own its schema and migration versions. Creating auth_kv
// ourselves makes its first migration fail with "table already exists".
export async function restoreKiroCredentials(home, credentials, initialize) {
  if (!credentials.length) return;
  if (!initialize) {
    const file = path.join(home, pendingCredentials);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(credentials), { mode: 0o600 });
    return { pending: true };
  }
  await writeKiroCredentials(home, credentials, initialize);
}

export async function restorePendingKiroCredentials(home, initialize) {
  const file = path.join(home, pendingCredentials);
  if (!fs.existsSync(file)) return false;
  const credentials = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(credentials) || credentials.some(row => typeof row?.key !== 'string' || !(typeof row.value === 'string' || row.value === null))) throw new Error('暂存的 Kiro 登录凭据无效');
  const relative = kiroDatabases.find(name => fs.existsSync(path.join(home, name)));
  if (!relative) await writeKiroCredentials(home, credentials, initialize);
  else {
    const db = new DatabaseSync(path.join(home, relative), { readOnly: true });
    try { if (!db.prepare('SELECT 1 FROM migrations LIMIT 1').get()) throw new Error('Kiro 登录数据库尚未完成初始化'); }
    finally { db.close(); }
    await writeKiroCredentials(home, credentials);
  }
  fs.rmSync(file, { force: true });
  return true;
}

async function writeKiroCredentials(home, credentials, initialize) {
  const stage = fs.mkdtempSync(path.join(home, '.credentials-'));
  try {
    let relative;
    if (initialize) {
      await initialize(stage);
      relative = kiroDatabases.find(name => fs.existsSync(path.join(stage, name)));
      if (!relative) throw new Error('Kiro 未生成登录数据库');
    } else relative = kiroDatabases.find(name => fs.existsSync(path.join(home, name)));
    if (!relative) throw new Error('Kiro 登录数据库不存在');
    const file = path.join(initialize ? stage : home, relative);
    const db = new DatabaseSync(file);
    try {
      if (!db.prepare('SELECT 1 FROM migrations LIMIT 1').get()) throw new Error('Kiro 登录数据库尚未完成初始化');
      db.exec('BEGIN IMMEDIATE; DELETE FROM auth_kv;');
      const insert = db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
      for (const row of credentials) insert.run(row.key, row.value);
      db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    } finally { db.close(); }
    if (!initialize) return;
    const target = path.join(home, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.chmodSync(file, 0o600);
    fs.renameSync(file, target);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
