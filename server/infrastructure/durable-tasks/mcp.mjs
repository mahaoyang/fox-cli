import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { backgroundTaskName, backgroundTaskDescription, backgroundTaskSchema } from '../../../shared/contracts/background-task.js';

export function createTaskMcpEndpoint(launch) {
  const scopes = new Map();
  let server, listening, closed = false;
  async function receive(req, res) {
    const resolveScope = scopes.get(req.headers.authorization);
    if (!resolveScope || req.url !== '/mcp' || req.headers.origin) return res.writeHead(403).end();
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
    let msg;
    // Capture the scope before reading the body so a slow request cannot cross into the next turn.
    const scope = resolveScope();
    try {
      let length = 0;
      const chunks = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 32768) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return res.writeHead(400).end(); }
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return res.writeHead(400).end();
    if (msg.id == null) return res.writeHead(202).end();
    let result, error;
    if (msg.method === 'initialize') result = {
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fox-background', version: '1.0.0' },
    };
    else if (msg.method === 'ping') result = {};
    else if (msg.method === 'tools/list') result = { tools: [
      { name: backgroundTaskName, description: backgroundTaskDescription, inputSchema: backgroundTaskSchema },
    ] };
    else if (msg.method === 'tools/call' && msg.params?.name === backgroundTaskName) {
      const authorized = () => Boolean(scope && scopes.get(req.headers.authorization) === resolveScope && resolveScope() === scope);
      try {
        if (!authorized()) throw new Error('当前轮次未授权登记后台任务');
        const task = await launch(scope, msg.params.arguments, authorized);
        result = { content: [{ type: 'text', text: JSON.stringify(task) }] };
      } catch (cause) {
        result = { isError: true, content: [{ type: 'text', text: cause.message || '后台任务登记失败' }] };
      }
    } else error = { code: -32601, message: 'Method not found' };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...(error ? { error } : { result }) }));
  }

  return {
    async grant(resolveScope) {
      if (closed) return;
      listening ||= new Promise((resolve, reject) => {
        server = http.createServer({ requestTimeout: 6000, headersTimeout: 5000 }, (req, res) => void receive(req, res));
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.unref(); resolve(server.address().port); });
      }).catch(error => { listening = undefined; throw error; });
      const port = await listening;
      if (closed) return;
      const authorization = 'Bearer ' + randomBytes(24).toString('hex');
      scopes.set(authorization, resolveScope);
      return {
        server: { type: 'http', name: 'fox-background', url: `http://127.0.0.1:${port}/mcp`,
          headers: [{ name: 'Authorization', value: authorization }] },
        dispose: () => scopes.delete(authorization),
      };
    },
    async close() {
      closed = true;
      scopes.clear();
      await listening?.catch(() => {});
      server?.close();
      server?.closeAllConnections();
    },
  };
}
