import { describeBundledTool, publishBundledFiles } from '../shared/bundled-skill.mjs';
import { createAuthorization } from './oauth.mjs';
import { desktopClient } from '../../../../vendor/search-console/config.mjs';
import { createSiteStore } from './store.mjs';

const name = 'search-console';
const id = 'builtin:' + name;

export function createSearchConsoleComponent({ ROOT, DATA }) {
  publishBundledFiles({ ROOT, DATA, name, files: ['config.mjs', 'google.mjs', 'cli.mjs', 'SKILL.md'] });
  const store = createSiteStore(DATA);
  const auth = createAuthorization(store.connect);

  async function route({ req, res, url, body, sendJson }) {
    if (url.pathname !== '/api/search-console') return;
    try {
      if (req.method === 'POST') {
        const payload = await body(req);
        switch (payload?.action) {
          case 'authorize':
            await auth.start(payload.youtube ? store.youtubeClient() : desktopClient(payload.client));
            break;
          case 'cancel':
            auth.stop();
            break;
          case 'clear':
            auth.stop();
            store.clear();
            break;
          case 'select':
            if (auth.status().pending) throw new Error('请等待授权完成');
            store.select(payload.site);
            break;
          default: throw new Error('未知操作');
        }
      } else if (req.method !== 'GET') return;
      return sendJson(res, 200, { ...store.status(), ...auth.status() });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  return {
    id, route,
    describe: () => describeBundledTool({
      ROOT, DATA, name, id, displayName: 'Google Search Console',
      description: '只读查询已选站点的 Google 搜索表现、热门页面、关键词和趋势',
    }),
  };
}
