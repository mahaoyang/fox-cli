import fs from 'node:fs';
import { writeAtomic } from './atomic-file.mjs';
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`无法读取存储 ${file}: ${error.message}`, { cause: error }); }
}
export function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2), true);
}
