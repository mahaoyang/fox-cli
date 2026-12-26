import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('./launch.mjs', import.meta.url));
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function createTaskLaunchEndpoint(launch, { maxBytes = 32768 } = {}) {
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
      const authorized = () => grants.get(req.headers.authorization) === grant && grant.expires >= Date.now();
      let length = 0;
      const chunks = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > maxBytes) throw new Error('任务声明过长');
        chunks.push(chunk);
      }
      value = await launch(grant.scope, JSON.parse(Buffer.concat(chunks).toString('utf8')), authorized);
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
    async grant(scope) {
      if (closed) return;
      pending ||= listen().catch(error => {
        pending = undefined;
        throw error;
      });
      const socket = await pending;
      if (closed) return;
      const token = randomBytes(24).toString('hex');
      for (const [key, grant] of grants) if (grant.expires < Date.now()) grants.delete(key);
      grants.set(token, { scope, expires: Date.now() + 3600000 });
      return {
        command: 'ELECTRON_RUN_AS_NODE=1 ' + [process.execPath, launcher, socket, token].map(shellQuote).join(' '),
        dispose: () => grants.delete(token),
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
