import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { deepseekTransport as bearerTransport } from './deepseek-http.mjs';

export function createCcrModelDiscovery(env, { getProxy } = {}) {
  return async config => {
    const providerId = config?.model_provider || 'openai';
    const provider = config?.model_providers?.[providerId];
    const baseUrl = provider?.base_url || (providerId === 'openai' && (config?.openai_base_url || env.OPENAI_BASE_URL));
    if (!baseUrl) return null;

    let key = provider?.env_key ? env[provider.env_key] : provider?.experimental_bearer_token;
    if (!key && (providerId === 'openai' || provider?.requires_openai_auth)) {
      const auth = env.CODEX_HOME && await readFile(path.join(env.CODEX_HOME, 'auth.json'), 'utf8')
        .then(JSON.parse).catch(() => null);
      key = env.OPENAI_API_KEY || ((!auth?.auth_mode || auth.auth_mode === 'apikey') ? auth?.OPENAI_API_KEY : undefined);
    }
    if (typeof key !== 'string' || !key.startsWith('cr_')) return null;

    let url;
    try { url = new URL(baseUrl); } catch { throw new Error('CCR 地址无效'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const proxy = getProxy?.();
    if (url.username || url.password || (url.protocol !== 'https:' && !(local && !proxy && url.protocol === 'http:'))) {
      throw new Error('CCR 模型列表需要 HTTPS 或本机 HTTP 地址');
    }
    const basePath = url.pathname.replace(/\/+$/, '');
    url.pathname = basePath.endsWith('/v1') ? basePath + '/models' : basePath + '/v1/models';
    url.search = url.hash = '';

    const transport = bearerTransport({ apiKey: key, proxy, baseUrl: url.origin, label: 'CCR' });
    try {
      const response = await transport.request(url.href, undefined, AbortSignal.timeout(8000));
      let body = '';
      for await (const chunk of response.setEncoding('utf8')) {
        body += chunk;
        if (body.length > 2 * 1024 * 1024) throw new Error('CCR 模型列表超出大小限制');
      }
      const { data } = JSON.parse(body);
      if (!Array.isArray(data) || data.some(entry => typeof entry?.id !== 'string' || !entry.id.trim())) {
        throw new Error('CCR 模型列表格式无效');
      }
      return [...new Set(data.map(entry => entry.id))];
    } catch (error) {
      if (error.status) throw new Error(`CCR 模型列表请求失败（HTTP ${error.status}）`);
      throw error;
    } finally {
      transport.close();
    }
  };
}
