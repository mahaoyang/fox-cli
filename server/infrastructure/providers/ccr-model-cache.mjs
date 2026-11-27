import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { discoverCcrModels } from './ccr.mjs';

const day = 24 * 60 * 60 * 1000;
const refreshes = new Map();

export async function cachedCcrModels(home, options) {
  const { baseUrl, apiKey } = options;
  if (!apiKey) return discoverCcrModels(options);
  const scope = createHash('sha256').update(JSON.stringify([baseUrl, apiKey])).digest('hex');
  const directory = path.join(home, '.ccr');
  const file = path.join(directory, `model-catalog-${scope}.json`);
  const stored = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  const previous = stored?.scope === scope && Number.isFinite(stored.checkedAt) && Array.isArray(stored.entries)
    ? stored.entries.filter(entry => typeof entry?.id === 'string' && Number.isFinite(entry.seenAt))
    : [];
  const now = Date.now();
  if (previous.length && now - stored.checkedAt < (stored.partial ? day / 24 : day)) {
    return { models: previous.map(entry => entry.id), catalogErrors: [] };
  }

  let refresh = refreshes.get(file);
  if (!refresh) {
    refresh = (async () => {
      const result = await discoverCcrModels(options);
      const checkedAt = Date.now();
      const partial = result.catalogErrors.length > 0;
      const entries = new Map(previous
        .filter(entry => checkedAt - entry.seenAt < 7 * day || partial)
        .map(entry => [entry.id, entry]));
      for (const id of result.models) entries.set(id, { id, seenAt: checkedAt });
      const catalog = { scope, checkedAt, partial, entries: [...entries.values()] };
      const temporary = path.join(directory, `model-catalog-${randomUUID()}.tmp`);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(catalog), { mode: 0o600 });
        await rename(temporary, file);
      } catch {
        // Discovery still works when the profile directory is read-only.
        await rm(temporary, { force: true }).catch(() => {});
      }
      return { models: catalog.entries.map(entry => entry.id), catalogErrors: result.catalogErrors };
    })().finally(() => refreshes.delete(file));
    refreshes.set(file, refresh);
  }
  if (!previous.length) return refresh;
  void refresh.catch(() => {});
  return { models: previous.map(entry => entry.id), catalogErrors: [] };
}
