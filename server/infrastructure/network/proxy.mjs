import net from 'node:net';
export { parseProxy } from '../../../shared/policies/proxy-config.js';
export function waitForPort(port, timeoutMs = 5000, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开')); return; }
    const deadline = Date.now() + timeoutMs;
    let timer, socket, settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      signal?.removeEventListener('abort', onAbort);
      error ? reject(error) : resolve();
    };
    const onAbort = () => finish(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const probe = () => {
      if (settled) return;
      socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => finish());
      socket.once('error', () => {
        socket.destroy();
        if (settled) return;
        if (Date.now() >= deadline) finish(new Error('sing-box 本地代理未能启动'));
        else timer = setTimeout(probe, 150);
      });
    };
    probe();
  });
}
