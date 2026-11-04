import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
export function machineSeed() {
  let raw = '';
  try { raw = fs.readFileSync('/etc/machine-id', 'utf8').trim(); } catch {}
  if (!raw) raw = [os.hostname(), os.userInfo().username, os.platform(), os.homedir()].join('|');
  return crypto.createHash('sha256').update('fox-cli-pool:' + raw).digest('hex').slice(0, 32);
}
