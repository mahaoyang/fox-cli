import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJson } from '../../persistence/json.mjs';

// Credentials live where each tool's own CLI reads them, unless the user overrides the file.
export function toolConfigPath(env, overrideKey, folder) {
  const override = String(env[overrideKey] || '').trim();
  if (override) {
    return override.startsWith('~') ? path.join(os.homedir(), override.slice(1)) : path.resolve(override);
  }
  const root = String(env.XDG_CONFIG_HOME || '').trim() || path.join(os.homedir(), '.config');
  return path.join(root, folder, 'config.json');
}

export function writeToolConfig(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, data);
}

export function maskSecret(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

export function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// Reads `KEY=value`, `export KEY=value` and `Key: value` lines into the named fields.
export function parseAssignments(text, fields) {
  const found = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/i, '');
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const field = Object.keys(fields).find(name => fields[name].includes(match[1].toLowerCase()));
    if (field) found[field] = match[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return found;
}

// A paste holding nothing but one token.
export function parseSingleToken(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return lines.length === 1 && !/\s/.test(lines[0]) && lines[0].length >= 8 ? lines[0] : '';
}
