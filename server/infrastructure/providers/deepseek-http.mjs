import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';

// Keep transport profile-local: never change global proxy settings or retry a billable request.
export function deepseekTransport({ apiKey, proxy, baseUrl = 'https://api.deepseek.com', label = 'DeepSeek', headers = {} }) {
  const agent = proxy ? new https.Agent() : undefined;
  const tunnels = new Set();
  if (agent) agent.createConnection = (options, callback) => {
    const endpoint = new URL(proxy);
    const tunnel = http.request({ hostname: endpoint.hostname, port: endpoint.port, method: 'CONNECT', path: `${options.host}:${options.port}`, timeout: 20000 });
    tunnels.add(tunnel);
    const cleanup = () => { tunnels.delete(tunnel); options.signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { cleanup(); tunnel.destroy(new Error(`${label} 连接已取消`)); };
    if (options.signal?.aborted) { onAbort(); return; }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    tunnel.once('connect', (response, socket) => {
      cleanup();
      if (response.statusCode !== 200) { socket.destroy(); callback(new Error(`${label} 代理连接失败`)); return; }
      const secure = tls.connect({ socket, servername: options.host });
      secure.once('secureConnect', () => callback(null, secure));
      secure.once('error', callback);
    });
    tunnel.once('timeout', () => { cleanup(); tunnel.destroy(new Error(`${label} 代理连接超时`)); });
    tunnel.once('error', error => { cleanup(); callback(error); });
    tunnel.once('close', cleanup);
    tunnel.end();
  };
  async function request(route, body, signal) {
    const url = new URL(route, baseUrl);
    const encoded = body ? JSON.stringify(body) : undefined;
    if (encoded && Buffer.byteLength(encoded) > 48 * 1024 * 1024) throw Object.assign(new Error(`${label} 对话超过 48 MiB 请求上限，请压缩或新建会话`), { rpcRejected: true });
    return await new Promise((resolve, reject) => {
      const req = (url.protocol === 'http:' ? http : https).request(url, {
        method: body ? 'POST' : 'GET', signal, agent,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...headers },
      }, async response => {
        if (response.statusCode >= 200 && response.statusCode < 300) { resolve(response); return; }
        let text = '';
        try { for await (const chunk of response) { text += chunk; if (text.length > 64000) break; } } catch {}
        let message; try { message = JSON.parse(text).error?.message; } catch {}
        const code = response.statusCode;
        reject(Object.assign(new Error(`${label} ${code}: ${message || response.statusMessage}`), { rpcRejected: true, status: code }));
      });
      req.once('error', error => {
        reject(encoded && req.writableFinished && !signal?.aborted ? new UnconfirmedResultError(error) : error);
      });
      req.setTimeout(180000, () => req.destroy(new Error(`${label} 请求等待超时；不会自动重发`)));
      req.end(encoded);
    });
  }
  return { request, close: () => { for (const tunnel of [...tunnels]) tunnel.destroy(new Error(`${label} 连接已断开`)); tunnels.clear(); agent?.destroy(); } };
}

export async function* deepseekEvents(response, label = 'DeepSeek') {
  let buffer = '';
  response.setEncoding('utf8');
  try {
    for await (const chunk of response) {
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, boundary).trim(); buffer = buffer.slice(boundary + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        if (payload) yield JSON.parse(payload);
      }
      if (buffer.length > 4 * 1024 * 1024) throw new Error(`${label} 流式数据异常`);
    }
  } catch (error) {
    throw new UnconfirmedResultError(error);
  }
  throw new UnconfirmedResultError(new Error(`${label} 响应中断`));
}
