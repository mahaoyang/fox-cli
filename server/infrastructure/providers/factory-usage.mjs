import fs from 'node:fs';
import path from 'node:path';
import { createDecipheriv } from 'node:crypto';
import { factoryCredentials } from './factory-credentials.mjs';
import { deepseekTransport } from './deepseek-http.mjs';

export function factoryUsageToken(home) {
  const dir = path.join(home, '.factory');
  if (fs.existsSync(path.join(dir, 'auth.v2.file'))) {
    try {
      const key = Buffer.from(fs.readFileSync(path.join(dir, 'auth.v2.key'), 'utf8').trim(), 'base64');
      const [iv, tag, body] = fs.readFileSync(path.join(dir, 'auth.v2.file'), 'utf8').trim().split(':').map(s => Buffer.from(s, 'base64'));
      const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAuthTag(tag);
      const auth = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
      if (typeof auth.access_token === 'string' && auth.access_token) return auth.access_token;
    } catch { throw new Error('Factory 登录凭据无法读取，请重新导入登录目录'); }
  }
  const key = factoryCredentials(home).apiKey;
  if (key) return key;
  throw new Error('请先导入 Factory 登录目录或设置 API Key');
}
export async function factoryUsage({ home, proxy, assertProxy = () => {}, request }) {
  assertProxy();
  const transport = request ? { request, close() {} } : deepseekTransport({ apiKey: factoryUsageToken(home), proxy, baseUrl: 'https://api.factory.ai', label: 'Factory' });
  try {
    const response = await transport.request('/api/billing/limits', undefined, AbortSignal.timeout(20000));
    let body = ''; for await (const chunk of response) { body += chunk; if (body.length > 1048576) throw new Error('Factory 额度响应过大'); }
    const raw = JSON.parse(body);
    if (!raw.limits?.standard) throw new Error('Factory 未返回额度窗口');
    const window = (value, minutes) => value && Number.isFinite(value.usedPercent) ? { usedPercent: value.usedPercent, windowDurationMins: minutes, resetsAt: value.windowEnd ? Date.parse(value.windowEnd) / 1000 : null } : null;
    const pool = value => ({ primary: window(value?.fiveHour, 300), secondary: window(value?.weekly, 10080), monthly: window(value?.monthly, 43200) });
    return { provider: 'factory', rateLimits: pool(raw.limits.standard), coreRateLimits: pool(raw.limits.core), extraUsageBalanceCents: raw.extraUsageBalanceCents };
  } catch (error) {
    if ([401, 403].includes(error.status)) throw new Error('Factory 额度查询未授权，请重新导入登录目录；API Key 可能无额度读取权限');
    throw error;
  } finally { transport.close(); }
}
