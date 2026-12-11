import { body, readRawBody, sendJson } from './http.mjs';
import { createZip, readZip } from '../infrastructure/files/zip.mjs';

const profileImportLimit = 20_000_000;

export function createApplicationRoutes({ execute, toolSettings = new Map() }) {
  return async ({ req, res, url, id, action, item }) => {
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
    let cloudProvidersPayload = null;
    let isZipImport = false;
    if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (operation === 'import-profiles' && (ct.includes('application/zip') || ct.includes('application/octet-stream'))) {
        isZipImport = true;
        const raw = await readRawBody(req, profileImportLimit);
        let entries;
        try { entries = readZip(raw, { maxBytes: profileImportLimit }); }
        catch (error) { return sendJson(res, 400, { error: error.message }); }
        const profileEntry = entries.find(e => e.name === 'profiles.json');
        const cloudEntry = entries.find(e => e.name === 'cloud-providers.json');
        if (!profileEntry && !cloudEntry) return sendJson(res, 400, { error: 'ZIP 配置文件缺少 profiles.json 或 cloud-providers.json' });
        if (profileEntry) {
          input = JSON.parse(profileEntry.data.toString('utf8'));
          if (input?.format !== 'fox-cli-profiles' || input.version !== 1 || !Array.isArray(input.profiles)) {
            return sendJson(res, 400, { error: '不是受支持的 Fox CLI 配置文件' });
          }
        }
        if (cloudEntry) {
          cloudProvidersPayload = JSON.parse(cloudEntry.data.toString('utf8'));
          if (!cloudProvidersPayload || typeof cloudProvidersPayload !== 'object' || Array.isArray(cloudProvidersPayload)) {
            return sendJson(res, 400, { error: '云厂商配置格式无效' });
          }
        }
      } else {
        input = await body(req, operation === 'import-profiles' ? profileImportLimit : 1_000_000);
      }
    }
    if (isZipImport) {
      let imported = 0;
      const failures = [];
      if (Array.isArray(input?.profiles) && input.profiles.length > 0) {
        const resProfiles = await execute({ operation, input, query: url.searchParams, id, variant: runtimeRoute, item });
        imported = resProfiles?.value?.imported || 0;
        if (Array.isArray(resProfiles?.value?.failures)) failures.push(...resProfiles.value.failures);
      }
      let cloudImported = 0;
      if (cloudProvidersPayload && typeof cloudProvidersPayload === 'object') {
        for (const [key, cfg] of Object.entries(cloudProvidersPayload)) {
          const setting = toolSettings?.get?.(key);
          if (!setting?.import || !cfg) continue;
          try {
            await setting.import({ text: JSON.stringify(cfg) });
            cloudImported += 1;
          } catch (err) {
            failures.push({ name: key, error: err?.message || '导入失败' });
          }
        }
      }
      return sendJson(res, 201, { imported, cloudImported, failures });
    }
    const result = await execute({ operation, input, query: url.searchParams, id, variant: runtimeRoute, item });
    if (!result) throw new Error(`Unhandled operation: ${operation}`);
    if (operation === 'export-profiles' && url.searchParams.get('format') === 'zip' && result.status === 200) {
      const cloudProviders = {};
      if (toolSettings?.entries) {
        for (const [key, setting] of toolSettings.entries()) {
          if (!setting?.export) continue;
          try {
            if (setting.read && !setting.read()?.configured) continue;
            const exported = setting.export();
            if (exported) cloudProviders[key] = exported;
          } catch {}
        }
      }
      const hasProfiles = Boolean(result.value?.profiles?.length);
      const hasCloud = Object.keys(cloudProviders).length > 0;
      if (!hasProfiles && !hasCloud) return sendJson(res, 400, { error: '没有可导出的配置' });
      const zipEntries = [
        { name: 'profiles.json', data: Buffer.from(JSON.stringify(result.value, null, 2) + '\n', 'utf8') },
      ];
      if (hasCloud) {
        zipEntries.push({ name: 'cloud-providers.json', data: Buffer.from(JSON.stringify(cloudProviders, null, 2) + '\n', 'utf8') });
      }
      const zip = createZip(zipEntries);
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="Fox-CLI-config-${new Date().toISOString().slice(0, 10)}.zip"`,
        'content-length': String(zip.length),
        'cache-control': 'no-store',
      });
      res.end(zip);
      return;
    }
    return sendJson(res, result.status, result.value);
  };
}
