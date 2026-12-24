import http from 'node:http';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { scope, sites, token } from '../../../../vendor/search-console/google.mjs';

const random = () => randomBytes(32).toString('base64url');

export function createAuthorization(onAuthorized) {
  let job, error = '';

  function stop(message = '') {
    error = message;
    if (!job) return;
    clearTimeout(job.timer);
    job.controller.abort();
    if (job.server.listening) job.server.close();
    job = null;
  }

  async function start(client) {
    if (!client) throw new Error('请先配置 YouTube 桌面客户端或导入 JSON');
    stop();
    const state = random(), verifier = random();
    const controller = new AbortController();
    const server = http.createServer(async (req, res) => {
      const reply = (code, text) => {
        res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end(text);
      };
      const url = URL.parse(req.url, 'http://127.0.0.1');
      if (job !== current || !current.url || req.method !== 'GET' || url?.pathname !== '/' ||
          url.searchParams.get('state') !== state) return reply(400, '无效的回调');
      current.url = '';
      server.close();
      try {
        const code = url.searchParams.get('code');
        if (!code) throw new Error('未完成 Google 授权');
        const result = await token(client, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: current.redirect }, controller.signal);
        if (job !== current) return reply(409, '授权已取消');
        if (!result.refresh_token) throw new Error('未获得离线访问权限，请重新授权');
        const list = await sites(result.access_token, controller.signal);
        if (job !== current) return reply(409, '授权已取消');
        onAuthorized(client, result.refresh_token, list);
        stop();
        reply(200, '授权成功，请返回 Fox 确认站点。可以关闭此页。');
      } catch (e) {
        if (job !== current) return reply(409, '授权已取消');
        stop(e instanceof SyntaxError ? 'Google 响应无效' : e.message);
        reply(400, '授权未完成，请返回 Fox 查看详情。');
      }
    });
    const current = job = { server, controller, timer: setTimeout(() => stop('授权超时，请重试'), 300000) };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      if (job !== current) return server.close();
      current.redirect = 'http://127.0.0.1:' + server.address().port + '/';
      current.url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: client.client_id, redirect_uri: current.redirect, response_type: 'code',
        scope, access_type: 'offline', prompt: 'consent', state, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
    } catch (e) {
      if (job === current) stop();
      throw e;
    }
  }

  return {
    start, stop,
    status: () => ({ pending: !!job, authUrl: job?.url || '', error }),
  };
}
