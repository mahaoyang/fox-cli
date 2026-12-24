import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSearchConsoleComponent } from '../server/infrastructure/components/search-console/index.mjs';
import { query, scope } from '../vendor/search-console/google.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-gsc-'));
const component = createSearchConsoleComponent({ ROOT, DATA });
const site = 'https://www.ping100.cc/';
const domain = 'sc-domain:ping100.cc';
const client = { client_id: 'example.apps.googleusercontent.com', client_secret: 'test-secret' };
const localFetch = globalThis.fetch;

async function call(payload, expected = 200) {
  return component.route({
    url: { pathname: '/api/search-console' }, req: { method: payload ? 'POST' : 'GET' },
    body: () => payload,
    sendJson(_, code, value) {
      assert.equal(code, expected, JSON.stringify(value));
      assert.doesNotMatch(JSON.stringify(value), /test-secret|test-refresh|test-access/);
      return value;
    },
  });
}

try {
  const skill = component.describe();
  assert.equal(skill.exists, true);
  const cli = path.join(skill.path, 'cli.mjs');
  assert.ok(fs.existsSync(cli));
  await call({ action: 'authorize', client: { web: client } }, 400);
  const keys = path.join(DATA, 'channel-bridge', 'keys');
  fs.mkdirSync(keys, { recursive: true });
  fs.writeFileSync(path.join(keys, 'youtube.json'), JSON.stringify({ oauth_client: client }));
  const start = await call({ action: 'authorize', youtube: true });
  const params = new URL(start.authUrl).searchParams;
  assert.equal(params.get('scope'), scope);
  assert.equal(params.get('client_id'), client.client_id);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('access_type'), 'offline');
  const callback = params.get('redirect_uri');
  assert.equal((await localFetch(callback + '?state=wrong&code=bad')).status, 400);
  assert.equal((await call()).pending, true);
  const base = 'https://www.googleapis.com/webmasters/v3/sites';
  const rows = [{ keys: ['test'], clicks: 5, impressions: 10, ctr: 0.5, position: 2 }];
  globalThis.fetch = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      const body = options.body;
      assert.equal(body.get('client_secret'), client.client_secret);
      if (body.get('grant_type') === 'authorization_code') {
        assert.equal(body.get('code'), 'good');
        assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), params.get('code_challenge'));
        return Response.json({ access_token: 'test-access', refresh_token: 'test-refresh', scope });
      }
      assert.equal(body.get('grant_type'), 'refresh_token');
      assert.equal(body.get('refresh_token'), 'test-refresh');
      return Response.json({ access_token: 'test-access' });
    }
    assert.equal(options.headers.Authorization, 'Bearer test-access');
    if (url === base) return Response.json({ siteEntry: [
      { siteUrl: site, permissionLevel: 'siteOwner' }, { siteUrl: domain, permissionLevel: 'siteFullUser' },
      { siteUrl: 'https://unverified.example/', permissionLevel: 'siteUnverifiedUser' },
    ] });
    assert.ok([site, domain].some(value => url === base + '/' + encodeURIComponent(value) + '/searchAnalytics/query'));
    assert.deepEqual(JSON.parse(options.body), {
      startDate: '2026-01-01', endDate: '2026-01-28', dimensions: ['query'], rowLimit: 50, type: 'web', dataState: 'final',
    });
    return Response.json({ rows });
  };
  assert.equal((await localFetch(callback + '?state=' + params.get('state') + '&code=good')).status, 200);
  const connected = await call();
  assert.deepEqual(connected.sites, [site, domain]);
  assert.ok(!('site' in connected));
  await call({ action: 'select', site }, 400);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [cli, 'sites'])), { sites: [site, domain] });
  const file = path.join(DATA, 'credentials', 'search-console.json');
  const config = JSON.parse(fs.readFileSync(file));
  assert.ok(!('site' in config));
  const args = ['2026-01-01', '2026-01-28', 'query', '50'];
  const results = await Promise.all([site, domain].map(value => query(config, value, ...args)));
  assert.deepEqual(results.map(result => result.site), [site, domain]);
  assert.deepEqual(results[0].rows, rows);
  await assert.rejects(query(config, 'https://unverified.example/', ...args), /站点标识/);
  await assert.rejects(query(config, site, '2026-02-30', '2026-03-02'), /起止日期/);
  await assert.rejects(query(config, site, '2026-01-01', '2026-01-28', 'bad'), /维度/);
  // Legacy grants remain valid, but their global selection is ignored.
  fs.writeFileSync(file, JSON.stringify({ ...config, site }));
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [cli, 'sites'])), { sites: [site, domain] });
  assert.throws(() => execFileSync(process.execPath, [cli, 'query', ...args], { stdio: 'pipe' }), /站点标识/);
  const retry = await call({ action: 'authorize', client: { installed: client } });
  const next = new URL(retry.authUrl).searchParams;
  await localFetch(next.get('redirect_uri') + '?state=' + next.get('state') + '&error=access_denied');
  assert.deepEqual((await call()).sites, [site, domain]);
  // Cancel while Google is still responding. Even a late successful reply must
  // neither request site data nor replace the previous grant.
  const pending = await call({ action: 'authorize', youtube: true });
  const auth = new URL(pending.authUrl).searchParams;
  const waiting = Promise.withResolvers(), result = Promise.withResolvers();
  let requests = 0;
  globalThis.fetch = async (_, options) => {
    requests++;
    waiting.resolve(options.signal);
    return result.promise;
  };
  const callbackReply = localFetch(auth.get('redirect_uri') + '?state=' + auth.get('state') + '&code=late');
  const signal = await waiting.promise;
  await call({ action: 'cancel' });
  assert.equal(signal.aborted, true);
  result.resolve(Response.json({ access_token: 'test-access', refresh_token: 'test-refresh', scope }));
  assert.equal((await callbackReply).status, 409);
  assert.equal(requests, 1);
  assert.deepEqual((await call()).sites, [site, domain]);
  for (const broken of [{ sites: site }, { sites: [] }, { refreshToken: '' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...config, ...broken }));
    assert.equal((await call()).invalid, true);
    assert.throws(() => execFileSync(process.execPath, [cli, 'sites'], { stdio: 'pipe' }), /授权文件无效/);
  }
  assert.deepEqual((await call({ action: 'clear' })).sites, []);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await call()).hasYoutubeClient, true);
  console.log('PASS: Search Console OAuth, per-query sites, skill publication and read-only analytics');
} finally {
  globalThis.fetch = localFetch;
  await call({ action: 'cancel' });
  fs.rmSync(DATA, { recursive: true, force: true });
}
