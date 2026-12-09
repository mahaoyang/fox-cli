import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('./launch.mjs', import.meta.url));
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function createTaskLaunchEndpoint(launch) {
  const grants = new Map();
  let pending, server, closed = false;

  async function receive(req, res) {
    let status = 400, value;
    try {
      const grant = grants.get(req.headers.authorization);
      if (!grant || grant.expires < Date.now() || req.method !== 'POST' || req.url !== '/') {
        status = 403;
        throw new Error('后台任务启动权限已过期，请从当前会话发起');
      }
      const scope = grant.resolveScope();
      const authorized = () => grants.get(req.headers.authorization) === grant && grant.expires >= Date.now() &&
        scope && grant.resolveScope() === scope;
      if (!authorized()) {
        status = 403;
        throw new Error('后台任务启动权限已过期，请从当前会话发起');
      }
      let length = 0;
      const chunks = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 32768) throw new Error('任务声明过长');
        chunks.push(chunk);
      }
      value = await launch(scope, JSON.parse(Buffer.concat(chunks).toString('utf8')), authorized);
      status = 200;
    } catch (error) { value = { error: error.message }; }
    res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' }).end(JSON.stringify(value));
  }

  async function listen() {
    // Linux abstract sockets disappear with the backend, including after SIGKILL.
    const socket = 'fox-work-' + randomBytes(24).toString('hex');
    server = http.createServer({ requestTimeout: 6000, headersTimeout: 5000 }, (req, res) => void receive(req, res));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen('\0' + socket, resolve);
    });
    server.unref();
    return socket;
  }

  return {
    async grant(scope, { resolveScope = () => scope, connection = false } = {}) {
      if (closed) return;
      pending ||= listen().catch(error => {
        pending = undefined;
        throw error;
      });
      const socket = await pending;
      if (closed) return;
      const token = randomBytes(24).toString('hex');
      for (const [key, grant] of grants) if (grant.expires < Date.now()) grants.delete(key);
      grants.set(token, { resolveScope, expires: connection ? Infinity : Date.now() + 3600000 });
      const dispose = () => grants.delete(token);
      if (connection) return { dispose, env: {
          FOX_BACKGROUND_NODE: process.execPath,
          FOX_BACKGROUND_LAUNCHER: launcher,
          FOX_BACKGROUND_SOCKET: socket,
          FOX_BACKGROUND_CAPABILITY: token,
      } };
      return {
        command: 'ELECTRON_RUN_AS_NODE=1 ' + [process.execPath, launcher, socket, token].map(shellQuote).join(' '),
        dispose,
      };
    },
    async close() {
      closed = true;
      grants.clear();
      await pending?.catch(() => {});
      server?.close();
      server?.closeAllConnections();
    },
  };
}
