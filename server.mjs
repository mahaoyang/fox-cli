import { startBackend } from './server/bootstrap/start.mjs';
import { fileURLToPath } from 'node:url';

await startBackend({ ROOT: fileURLToPath(new URL('.', import.meta.url)) });
