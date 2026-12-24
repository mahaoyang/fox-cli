import { readGrant } from './config.mjs';
import { query } from './google.mjs';

try {
  const file = new URL('../credentials/search-console.json', import.meta.url);
  const config = readGrant(file);
  const [command, ...args] = process.argv.slice(2);
  if (!config.refreshToken) throw new Error('请在 Fox 设置 → 工具与扩展中开启「视频工具」，再到第三方服务 → Google Search Console 授权');
  if (command === 'sites' && !args.length) console.log(JSON.stringify({ sites: config.sites }));
  else if (command === 'query' && args.length >= 3 && args.length <= 5) console.log(JSON.stringify(await query(config, ...args)));
  else throw new Error('用法：sites 或 query <站点> YYYY-MM-DD YYYY-MM-DD [total|维度] [行数]');
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof SyntaxError ? '配置或接口响应无效' : error.message }));
  process.exitCode = 1;
}
