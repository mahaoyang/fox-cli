import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ccrClientFamily } from '../../../shared/policies/providers.js';
import { discoverCcrModels } from './ccr.mjs';

const day = 24 * 60 * 60 * 1000;
const retryInterval = day / 24;
const refreshes = new Map();
const validClient = client => client === 'claude' || client === 'codex';
const catalogResult = (entries, catalogErrors = []) => ({
  models: entries.map(entry => entry.id),
  clients: Object.fromEntries(entries.map(entry => [entry.id, validClient(entry.client) ? entry.client : ccrClientFamily(entry.id)])),
  catalogErrors,
});

export async function cachedCcrModels(home, options) {
  const { baseUrl, apiKey, signal } = options;
  if (!apiKey) return discoverCcrModels(options);
  const scope = createHash('sha256').update(JSON.stringify([baseUrl, apiKey])).digest('hex');
  const directory = path.join(home, '.ccr');
  const file = path.join(directory, `model-catalog-${scope}.json`);
  const stored = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  const previous = stored?.scope === scope && Number.isFinite(stored.checkedAt) && Array.isArray(stored.entries)
    ? stored.entries.filter(entry => typeof entry?.id === 'string' && Number.isFinite(entry.seenAt))
    : [];
  const now = Date.now();
  if (previous.length && previous.every(entry => validClient(entry.client)) && stored.sampled && now - stored.checkedAt < (stored.partial ? retryInterval : day)) {
    return catalogResult(previous);
  }

  let refresh = refreshes.get(file);
  if (!refresh) {
    refresh = (async () => {
      const first = await Promise.allSettled([discoverCcrModels(options)]);
      if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
      const initial = first[0].status === 'fulfilled' ? first[0].value : null;
      const needsConfirmation = !previous.length || !stored?.sampled || !initial
        || initial.catalogErrors.length || previous.some(entry => !initial.models.includes(entry.id));
      const samples = needsConfirmation
        ? first.concat(await Promise.allSettled([discoverCcrModels(options), discoverCcrModels(options)]))
        : first;
      if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
      const models = new Map();
      const catalogErrors = new Set();
      for (const sample of samples) {
        if (sample.status === 'fulfilled') {
          for (const id of sample.value.models) {
            const client = sample.value.clients[id];
            if (!models.has(id) || client === ccrClientFamily(id)) models.set(id, client);
          }
          for (const message of sample.value.catalogErrors) catalogErrors.add(message);
        } else {
          catalogErrors.add(sample.reason.message);
        }
      }
      if (!models.size && !previous.length) throw new Error([...catalogErrors].join('；'));
      const checkedAt = Date.now();
      const entries = new Map(previous
        .filter(entry => checkedAt - entry.seenAt < 7 * day || catalogErrors.size)
        .map(entry => [entry.id, entry]));
      const partial = !!catalogErrors.size || [...entries.keys()].some(id => !models.has(id));
      for (const [id, client] of models) entries.set(id, { id, client, seenAt: checkedAt });
      const catalog = { scope, checkedAt, partial, sampled: true, entries: [...entries.values()] };
      const temporary = path.join(directory, `model-catalog-${randomUUID()}.tmp`);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(catalog), { mode: 0o600 });
        await rename(temporary, file);
      } catch {
        // Discovery still works when the profile directory is read-only.
        await rm(temporary, { force: true }).catch(() => {});
      }
      return catalogResult(catalog.entries, [...catalogErrors]);
    })().finally(() => refreshes.delete(file));
    refreshes.set(file, refresh);
  }
  if (!previous.length) {
    if (!signal) return refresh;
    return await new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开')); return; }
      const onAbort = () => reject(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开'));
      signal.addEventListener('abort', onAbort, { once: true });
      refresh.then(
        value => { signal.removeEventListener('abort', onAbort); resolve(value); },
        error => { signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }
  void refresh.catch(() => {});
  return catalogResult(previous);
}
