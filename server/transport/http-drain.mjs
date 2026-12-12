import { sendJson } from './http.mjs';

export function createHttpDrain(handler) {
  const inFlight = new Set();
  let stopping = false;

  async function handle(req, res) {
    if (stopping) {
      res.setHeader('Connection', 'close');
      return sendJson(res, 503, { error: '应用正在退出' });
    }
    const responseDone = new Promise(resolve => {
      function done() {
        res.off('finish', done);
        res.off('close', done);
        resolve();
      }
      res.once('finish', done);
      res.once('close', done);
    });
    const task = Promise.resolve().then(() => handler(req, res)).catch(error => {
      res.destroy(error);
      console.error('HTTP 请求处理失败:', error);
    });
    const pending = Promise.all([task, responseDone]);
    inFlight.add(pending);
    await pending;
    inFlight.delete(pending);
  }

  async function close(server, closeStreams, timeoutMs = 3000) {
    stopping = true;
    const serverClosed = new Promise(resolve => server.close(resolve));
    closeStreams();
    let timer;
    try {
      await Promise.race([
        Promise.all(inFlight).then(() => {
          server.closeIdleConnections();
          return serverClosed;
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`HTTP 排空超时，仍有 ${inFlight.size} 个请求在执行`)), timeoutMs);
        }),
      ]);
    } catch (error) {
      server.closeAllConnections();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return { handle, close };
}
