import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Agent, request } from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const agents = new Map();
function agentFor(proxy) {
  let agent = agents.get(proxy);
  if (!agent) {
    agent = new Agent({ keepAlive: true, proxyEnv: { https_proxy: proxy, HTTPS_PROXY: proxy, no_proxy: process.env.no_proxy, NO_PROXY: process.env.NO_PROXY } });
    agents.set(proxy, agent);
  }
  return agent;
}

export async function fetchRuntime(url, options = {}, redirects = 0) {
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (!proxy) return fetch(url, options);
  const target = new URL(url);
  if (target.protocol !== 'https:' || redirects > 8) throw new Error('更新下载重定向无效');
  const response = await new Promise((resolve, reject) => {
    const req = request(target, { agent: agentFor(proxy), headers: options.headers, signal: options.signal }, resolve);
    req.once('error', reject);
    req.end();
  });
  const { statusCode: status, headers } = response;
  if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
    response.resume();
    return fetchRuntime(new URL(headers.location, target), options, redirects + 1);
  }
  const noBody = [204, 205, 304].includes(status);
  if (noBody) response.resume();
  return new Response(noBody ? null : Readable.toWeb(response), { status, headers });
}

export async function packageDigest(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Resumes a partial file and keeps it on failure, so a retry continues where it stopped.
export async function downloadPackage(fetch, release, file, activity) {
  const algo = release.hashAlgo === 'sha512' ? 'sha512' : 'sha256';
  const expected = (algo === 'sha512' ? release.sha512 : release.sha256).toLowerCase();
  for (let attempt = 0; attempt < 3; attempt++) {
    let offset = 0;
    const stat = await fs.promises.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat?.isFile() && stat.nlink === 1) offset = stat.size;
    else if (stat) await fs.promises.unlink(file);
    if (offset && await packageDigest(file, algo) === expected) return;
    const controller = new AbortController();
    let timer;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new Error('下载连续 90 秒无进展，已保留断点，请重试')), 90000); };
    touch();
    try {
      activity.downloaded = offset;
      const response = await fetch(release.url, { signal: controller.signal, headers: offset ? { Range: `bytes=${offset}-` } : {} });
      if (response.status === 416) { await fs.promises.rm(file, { force: true }); throw new Error('下载断点已失效，重新下载'); }
      if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}`);
      if (response.status === 206) {
        const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!range || Number(range[1]) !== offset || Number(range[2]) < offset || Number(range[2]) >= Number(range[3])) throw new Error('服务器返回的续传范围无效');
        activity.total = Number(range[3]);
      } else {
        offset = 0;
        activity.total = Number(response.headers.get('content-length')) || null;
      }
      let received = offset;
      activity.downloaded = received;
      await pipeline(Readable.from((async function* () {
        for await (const part of response.body) {
          touch(); received += part.length;
          if (received > 1024 ** 3) throw new Error('下载文件过大');
          activity.downloaded = received; yield part;
        }
      })()), fs.createWriteStream(file, { flags: offset ? 'a' : 'w', mode: 0o600 }));
      if (await packageDigest(file, algo) !== expected) {
        await fs.promises.rm(file, { force: true });
        throw new Error(`${algo.toUpperCase()} 校验失败，重新下载；已保留原版本`);
      }
      return;
    } catch (error) {
      controller.abort();
      if (attempt === 2) throw error;
      activity.phase = '下载重试中（保留断点）';
    } finally { clearTimeout(timer); }
  }
}
