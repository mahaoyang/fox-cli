import net from 'node:net';
export { parseProxy } from '../../../shared/policies/proxy-config.js';
export function waitForPort(port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const probe = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => { socket.destroy(); if (Date.now() >= deadline) reject(new Error('sing-box 本地代理未能启动')); else setTimeout(probe, 150); });
    };
    probe();
  });
}
