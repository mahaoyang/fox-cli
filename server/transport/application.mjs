import { body, readRawBody, sendJson } from './http.mjs';

const profileImportLimit = 20_000_000;

export function createApplicationRoutes({ execute }) {
  return async ({ req, res, url, id, item }) => {
    const runtimeRoute = url.pathname.match(/^\/api\/runtimes\/(kiro-cli|sing-box|codex|claude|agy)\/(install|rollback|uninstall)$/);
    let operation;
    if (url.pathname === '/api/attachments' && req.method === 'GET') operation = 'list-attachments';
    if (url.pathname === '/api/attachments/delete' && req.method === 'POST') operation = 'delete-attachments';
    if (url.pathname === '/api/attachments/preview' && req.method === 'GET') operation = 'preview-attachment';
    if (url.pathname === '/api/attachments/open' && req.method === 'POST') operation = 'open-attachment';
    if (url.pathname === '/api/profile-transfer' && req.method === 'GET') operation = 'export-profiles';
    if (url.pathname === '/api/profile-transfer' && req.method === 'POST') operation = 'import-profiles';
    if (url.pathname === '/api/app-update' && req.method === 'GET') operation = 'app-version';
    if (url.pathname === '/api/app-update/check' && req.method === 'POST') operation = 'check-update';
    if (url.pathname === '/api/background-work/prepare-shutdown' && req.method === 'POST') operation = 'prepare-background-shutdown';
    if (url.pathname === '/api/settings' && ['GET', 'PATCH'].includes(req.method)) operation = req.method === 'GET' ? 'get-settings' : 'update-settings';
    if (req.method === 'GET' && url.pathname === '/api/history-cleanup') operation = 'preview-cleanup';
    if (req.method === 'POST' && url.pathname === '/api/history-cleanup') operation = 'cleanup-history';
    if (req.method === 'GET' && url.pathname === '/api/history-clear') operation = 'preview-clear';
    if (req.method === 'POST' && url.pathname === '/api/history-clear') operation = 'clear-history';
    if (req.method === 'GET' && url.pathname === '/api/history-clear-unkept') operation = 'preview-clear-unkept';
    if (req.method === 'POST' && url.pathname === '/api/history-clear-unkept') operation = 'clear-history-unkept';
    if (req.method === 'PATCH' && url.pathname === '/api/defaults') operation = 'update-defaults';
    if (req.method === 'POST' && url.pathname === '/api/release') operation = 'release';
    if (req.method === 'GET' && url.pathname === '/api/runtimes') operation = 'runtimes';
    if (req.method === 'POST' && url.pathname === '/api/runtimes/cleanup') operation = 'cleanup-runtimes';
    if (req.method === 'POST' && url.pathname === '/api/runtimes/check') operation = 'check-runtimes';
    if (req.method === 'POST' && url.pathname === '/api/cli-command') operation = 'cli-command';
    if (req.method === 'POST' && url.pathname === '/api/projects/cleanup') operation = 'cleanup-projects';
    if (req.method === 'POST' && url.pathname === '/api/attachments/cleanup') operation = 'cleanup-attachments';
    if (req.method === 'POST' && url.pathname === '/api/cleanup') operation = 'cleanup-profiles';
    if (req.method === 'POST' && url.pathname === '/api/instances') operation = 'create-profile';
    if (req.method === 'POST' && runtimeRoute) operation = 'runtime-operation';
    if (!operation) return;

    let input = {};
    if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (operation === 'import-profiles' && (ct.includes('application/zip') || ct.includes('application/octet-stream'))) {
        const zipBuffer = await readRawBody(req, profileImportLimit);
        input = { zipBuffer, maxBytes: profileImportLimit };
      } else {
        input = await body(req, operation === 'import-profiles' ? profileImportLimit : 1_000_000);
      }
    }

    const result = await execute({ operation, input, query: url.searchParams, id, variant: runtimeRoute, item });
    if (!result) throw new Error(`Unhandled operation: ${operation}`);
    if (result.status === 200 && result.value?.zip instanceof Uint8Array) {
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${result.value.filename || 'Fox-CLI-config.zip'}"`,
        'content-length': String(result.value.zip.byteLength),
        'cache-control': 'no-store',
      });
      res.end(result.value.zip);
      return;
    }
    return sendJson(res, result.status, result.value);
  };
}
