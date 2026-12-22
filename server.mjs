import { openFilePack } from './server/bootstrap/file-pack.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
// Must run before the backend's own modules are imported.
const packedAssets = openFilePack(ROOT);
const { startBackend } = await import('./server/bootstrap/start.mjs');
await startBackend({ ROOT, packedAssets });
