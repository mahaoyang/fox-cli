import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../persistence/json.mjs';
import { desktopClient, readGrant } from '../../../../vendor/search-console/config.mjs';

export function createSiteStore(DATA) {
  const file = path.join(DATA, 'credentials', 'search-console.json');
  const youtube = path.join(DATA, 'channel-bridge', 'keys', 'youtube.json');
  function youtubeClient() {
    try { return desktopClient(readJson(youtube, null)); } catch { return null; }
  }

  function save(config) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJson(file, config);
  }

  return {
    youtubeClient,
    status() {
      const hasYoutubeClient = !!youtubeClient();
      try {
        const config = readGrant(file);
        return { hasYoutubeClient, sites: config.sites };
      } catch {
        return { hasYoutubeClient, sites: [], invalid: true };
      }
    },
    connect(client, refreshToken, sites) {
      save({ client, refreshToken, sites });
    },
    clear: () => fs.rmSync(file, { force: true }),
  };
}
