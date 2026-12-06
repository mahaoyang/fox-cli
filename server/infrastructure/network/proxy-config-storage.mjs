import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';

export function findLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export function createProxyConfigStorage(dataDirectory) {
  return {
    async withCheckConfig(config, check) {
      const directory = fs.mkdtempSync(path.join(dataDirectory, '.proxy-check-'));
      const file = path.join(directory, 'config.json');
      try {
        fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
        return await check(file);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
    writeProfileConfig(id, config) {
      const file = path.join(dataDirectory, 'profiles', id, 'sing-box.json');
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
      return file;
    },
  };
}
