import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';

export { proxyNodes } from '../../../shared/policies/proxy-config.js';

// HTTPS destination is fixed; CONNECT ensures the reported address is the proxy exit.
export function exitInfo(proxy) {
  return new Promise((resolve, reject) => {
    let tunnel, request, socket;
    const timer = setTimeout(() => finish(new Error('出口检测超时')), 12000);
    const finish = (error, value) => { clearTimeout(timer); request?.destroy(); socket?.destroy(); tunnel?.destroy(); error ? reject(error) : resolve(value); };
    const read = response => {
      let raw = '';
      response.on('data', c => { raw += c; if (raw.length > 65536) finish(new Error('出口响应过大')); });
      response.on('error', finish);
      response.on('end', () => { try { const d = JSON.parse(raw); if (response.statusCode !== 200 || d.success === false || !net.isIP(d.ip)) throw new Error('出口查询失败'); finish(null, { ip: d.ip, countryCode: /^[A-Za-z]{2}$/.test(d.country_code || '') ? d.country_code.toUpperCase() : '', location: [...new Set([d.country, d.region, d.city].filter(Boolean))].join(' · '), isp: d.connection?.isp || '', checkedAt: Date.now() }); } catch (e) { finish(e); } });
    };
    if (!proxy) { request = https.get('https://ipwho.is/', read); request.on('error', finish); return; }
    const p = new URL(proxy);
    tunnel = http.request({ hostname: p.hostname, port: p.port, method: 'CONNECT', path: 'ipwho.is:443' });
    tunnel.on('error', finish);
    tunnel.on('connect', (response, connection, head) => {
      socket = connection;
      if (response.statusCode !== 200) return finish(new Error('代理连接失败'));
      if (head.length) connection.unshift(head);
      const secure = tls.connect({ socket: connection, servername: 'ipwho.is' });
      socket = secure; secure.on('error', finish);
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => secure;
      request = https.get({ hostname: 'ipwho.is', path: '/', agent }, read);
      request.on('error', finish);
    });
    tunnel.end();
  });
}
