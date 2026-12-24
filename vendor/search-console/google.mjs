export const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
const sitesUrl = 'https://www.googleapis.com/webmasters/v3/sites';

async function request(url, options) {
  const timeout = AbortSignal.timeout(25000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(url, { ...options, signal, redirect: 'error' });
  if (!response.ok) {
    if (response.status === 403) throw new Error('请检查 Google Cloud 是否启用了 Search Console API，以及账号的站点权限');
    if ([400, 401].includes(response.status) && url.includes('oauth2.googleapis.com')) {
      throw new Error('Google 授权无效，请检查桌面客户端并重新授权');
    }
    throw new Error(`Google 请求失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function token(client, grant, signal) {
  const result = await request('https://oauth2.googleapis.com/token', {
    method: 'POST', signal, body: new URLSearchParams({ ...client, ...grant }),
  });
  if (!result.access_token || (result.scope && !result.scope.split(' ').includes(scope))) {
    throw new Error('未获得 Search Console 读取权限');
  }
  return result;
}

export async function sites(accessToken, signal) {
  const result = await request(sitesUrl, { signal, headers: { Authorization: 'Bearer ' + accessToken } });
  const list = (result.siteEntry || []).filter(entry => entry.permissionLevel !== 'siteUnverifiedUser')
    .map(entry => entry.siteUrl).filter(Boolean);
  if (!list.length) throw new Error('此 Google 账号没有已验证的 Search Console 站点');
  return list;
}

export async function query({ client, refreshToken, site }, startDate, endDate, group = 'total', limit = '100') {
  if (!site) throw new Error('请在 Fox 设置 → 云厂商 → Google Search Console 授权并选择站点');
  const valid = day => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
  if (!valid(startDate) || !valid(endDate) || startDate > endDate) throw new Error('请提供有效的起止日期 YYYY-MM-DD');
  const dimensions = group === 'total' ? [] : group.split(',');
  if (new Set(dimensions).size !== dimensions.length ||
      dimensions.some(d => !['date', 'query', 'page', 'country', 'device'].includes(d))) throw new Error('无效的查询维度');
  const rowLimit = Number(limit);
  if (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 25000) throw new Error('行数范围为 1–25000');
  const { access_token } = await token(client, { grant_type: 'refresh_token', refresh_token: refreshToken });
  const result = await request(`${sitesUrl}/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate, endDate, dimensions, rowLimit, type: 'web', dataState: 'final' }),
  });
  return { site, startDate, endDate, dimensions, rowLimit, rows: result.rows || [] };
}
