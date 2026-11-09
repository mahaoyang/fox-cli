import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from './json.mjs';
import { readLiveJson } from '../files/live-observation.mjs';
import { LIVE_PROTOCOL as protocol, LIVE_OPERATIONS } from '../../../shared/contracts/live.js';

export function liveRequestDigest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

export function createLiveStore(DATA) {
  const root = path.join(DATA, 'runtime');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    owners() {
      return fs.readdirSync(root).flatMap((name) => {
        try {
          const owner = readJson(path.join(root, name, 'owner.json'), null);
          return owner ? [owner] : [];
        } catch {
          return [];
        }
      });
    },
    open(id, sid) {
      const key = liveRequestDigest([id, sid]);
      const dir = path.join(root, key);
      for (const sub of ['requests', 'responses', 'events']) {
        fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
      }
      const state = readJson(path.join(dir, 'snapshot.json'), {
        protocol,
        revision: 0,
        seq: 0,
        graph: null,
        watches: [],
        events: [],
        receipts: {},
        changes: []
      });
      delete state.autoRespond;
      if (!fs.existsSync(path.join(dir, 'snapshot.json'))) {
        writeJson(path.join(dir, 'snapshot.json'), state);
      }
      writeJson(path.join(dir, 'connection.json'), {
        protocol,
        bindingId: key,
        directory: dir,
        operations: LIVE_OPERATIONS
      });
      writeJson(path.join(dir, 'owner.json'), { id, sid });
      return { id, sid, dir, state };
    },
    save(binding) {
      writeJson(path.join(binding.dir, 'snapshot.json'), binding.state);
    },
    remove(id, sid) {
      // Derive the owned directory; never follow an artifact or watch path.
      fs.rmSync(path.join(root, liveRequestDigest([id, sid])), { recursive: true, force: true });
    },
    event(binding, event) {
      writeJson(path.join(binding.dir, 'events', `${event.seq}.json`), event);
    },
    pending(binding) {
      return fs
        .readdirSync(path.join(binding.dir, 'requests'))
        .filter(
          (name) =>
            /^[\w-]{1,100}\.json$/.test(name) && !fs.existsSync(path.join(binding.dir, 'responses', name))
        )
        .slice(0, 200);
    },
    readRequest(binding, name) {
      return readLiveJson(path.join(binding.dir, 'requests', name));
    },
    respond(binding, name, response) {
      writeJson(path.join(binding.dir, 'responses', name), response);
    }
  };
}
