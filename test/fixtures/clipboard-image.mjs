import { createHash } from 'node:crypto';

export function clipboardImage(name) {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const hash = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex');
  return { source: 'clipboard-image', name, data, hash };
}
