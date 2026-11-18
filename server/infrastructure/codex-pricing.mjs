import path from 'node:path';
import { readJson, writeJson } from './persistence/json.mjs';

const pricingUrl = 'https://developers.openai.com/api/docs/pricing.md';

export function parseStandardPrices(markdown) {
  const section = markdown.match(/^### Standard pricing data\s*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/m)?.[1] || '';
  const specialized = markdown.match(/^Specialized models\s+Speed\s+Prices per 1M tokens\.\s+Standard\s+### Grouped Pricing Table data\s*\n((?:\s*^\|[^\n]+\n)+)/m)?.[1] || '';
  const prices = Object.create(null);
  let standardTable = false;
  let groupedTable = false;
  for (const line of (section + '\n' + specialized).split('\n')) {
    if (!line.startsWith('|')) {
      standardTable = false;
      groupedTable = false;
      continue;
    }
    const columns = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (columns[0] === 'Category') groupedTable = true;
    if (groupedTable) columns.shift();
    const [model, ...cells] = columns;
    if (model === 'Model') {
      const columns = cells.slice(0, 3).map(cell => cell.replace(/^Short context /, '').toLowerCase());
      standardTable = columns.join(',') === 'input,output,cached input';
      continue;
    }
    if (!standardTable || !/^[a-z0-9][a-z0-9.-]*(?: \(short context\)| \(<\d+K context length\))?$/.test(model)) continue;
    const values = cells.slice(0, 3);
    if (values.length === 3 && values.every(value => /^\$\d+(?:\.\d+)?$/.test(value) || value === '-')
      && values[0] !== '-' && values[1] !== '-') {
      prices[model.split(' ')[0]] = values.map(value => value === '-' ? null : Number(value.slice(1)));
    }
  }
  return prices;
}

export async function fetchCodexPrices() {
  const response = await fetch(pricingUrl, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Object.assign(new Error('无法获取 Codex 价格'), { status: 502 });
  const prices = parseStandardPrices(await response.text());
  if (!Object.keys(prices).length) throw Object.assign(new Error('无法读取 Codex 标准档价格'), { status: 502 });
  return prices;
}

export function createCodexPriceCache(directory) {
  const file = path.join(directory, 'codex-prices.json');
  let saved = {};
  try { saved = readJson(file, {}) || {}; } catch {}
  const prices = Object.assign(Object.create(null), saved.prices);
  let lastAttempt = saved.lastAttempt || 0;
  let pending;
  const persist = () => {
    try { writeJson(file, { prices, lastAttempt }); } catch {}
  };
  return async models => {
    const missing = models.some(id => /^[a-z0-9][a-z0-9.-]*$/.test(id) && !prices[id]
      && !prices[id.replace(/-\d{4}-\d{2}-\d{2}$/, '')]);
    if (!missing) return prices;
    if (pending) {
      await pending;
      return prices;
    }
    const now = Date.now();
    if (now >= lastAttempt && now - lastAttempt < 3600000) return prices;
    lastAttempt = now;
    persist();
    pending = fetchCodexPrices().then(rows => {
      Object.assign(prices, rows);
      persist();
    }).catch(() => {}).finally(() => { pending = undefined; });
    await pending;
    return prices;
  };
}
