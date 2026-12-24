import fs from 'node:fs';
import { query } from './google.mjs';

try {
  const file = new URL('../credentials/search-console.json', import.meta.url);
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const [command, ...args] = process.argv.slice(2);
  if (!config.site) throw new Error('请在 Fox 设置 → 云厂商 → Google Search Console 授权并选择站点');
  if (command === 'site') console.log(JSON.stringify({ site: config.site }));
  else if (command === 'query' && args.length <= 4) console.log(JSON.stringify(await query(config, ...args)));
  else throw new Error('用法：site 或 query YYYY-MM-DD YYYY-MM-DD [total|维度] [行数]');
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof SyntaxError ? '配置或接口响应无效' : error.message }));
  process.exitCode = 1;
}
