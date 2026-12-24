import fs from 'node:fs';

function clientFields(client) {
  if (typeof client?.client_id !== 'string' || !client.client_id.endsWith('.apps.googleusercontent.com') ||
      typeof client.client_secret !== 'string' || !client.client_secret.trim()) {
    throw new Error('请导入 Google 桌面应用 OAuth 客户端 JSON');
  }
  return { client_id: client.client_id, client_secret: client.client_secret };
}

export function desktopClient(raw) {
  return clientFields(raw?.installed || raw?.oauth_client);
}

// Fox and the standalone skill must accept exactly the same saved grant.
export function readGrant(file) {
  try {
    const { client, refreshToken, sites, site } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof refreshToken !== 'string' || !refreshToken ||
        !Array.isArray(sites) || !sites.length || !sites.every(value => typeof value === 'string' && value) ||
        (site !== '' && !sites.includes(site))) throw new Error();
    return { client: clientFields(client), refreshToken, sites, site };
  } catch (error) {
    if (error.code === 'ENOENT') return { sites: [], site: '' };
    throw new Error('本地授权文件无效，请重新授权或清除。');
  }
}
