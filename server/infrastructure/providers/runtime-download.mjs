import { Agent, request } from 'node:https';
import { Readable } from 'node:stream';

const agents = new Map();
function agentFor(proxy) {
  let agent = agents.get(proxy);
  if (!agent) {
    agent = new Agent({ keepAlive: true, proxyEnv: { https_proxy: proxy, HTTPS_PROXY: proxy, no_proxy: process.env.no_proxy, NO_PROXY: process.env.NO_PROXY } });
    agents.set(proxy, agent);
  }
  return agent;
}

export async function fetchRuntime(url, options = {}, redirects = 0) {
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (!proxy) return fetch(url, options);
  const target = new URL(url);
  if (target.protocol !== 'https:' || redirects > 8) throw new Error('更新下载重定向无效');
  const response = await new Promise((resolve, reject) => {
    const req = request(target, { agent: agentFor(proxy), headers: options.headers, signal: options.signal }, resolve);
    req.once('error', reject);
    req.end();
  });
  const { statusCode: status, headers } = response;
  if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
    response.resume();
    return fetchRuntime(new URL(headers.location, target), options, redirects + 1);
  }
  const noBody = [204, 205, 304].includes(status);
  if (noBody) response.resume();
  return new Response(noBody ? null : Readable.toWeb(response), { status, headers });
}
