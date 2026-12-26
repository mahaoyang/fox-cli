import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';

import { acquireBrowser } from './fox-fixture.mjs';
const { browser, releaseBrowser } = await acquireBrowser();
try {
  const page = await browser.newPage();
  const errors = [];
  const uploads = [], openedAssets = [];
  const cleanupRequests = [];
  const importRequests = [];
  const authUrl = 'https://accounts.example.test/authorize';
  const channelRequests = [];
  const sentReplies = [];
  let finishReply;
  const heldReply = new Promise(resolve => { finishReply = resolve; });
  let rejectSave = true;
  const delayedRead = Promise.withResolvers();
  let holdRead = true;
  let defaults = {
    original: { mode: 'off', publish: false },
    subtitles: { mode: 'off', publish: false, languages: [] },
    metadata: { mode: 'off', publish: false, languages: [], fields: ['title', 'description'] },
  }, override;
  let channel, authDone = false, categoryFails = true;
  await page.addInitScript(() => {
    window.openedAuthWindows = [];
    window.open = url => window.openedAuthWindows.push(url);
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.copiedAuthUrl = text; },
    } });
  });
  page.on('pageerror', error => errors.push(error.message));
  let oldFilter, firstUpload;
  const heldFilter = new Promise(resolve => { oldFilter = resolve; });
  const heldUpload = new Promise(resolve => { firstUpload = resolve; });
  const asset = id => ({ id, name: id, category: 'other', scope: 'shared', exists: true });
  await page.route('http://fox.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      const html = (await readPublicAsset('/index.html')).toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    if (url.pathname === '/api/channels/status') {
      return route.fulfill({ json: { channels: channel ? [channel] : [] } });
    }
    if (url.pathname === '/api/channels') {
      channelRequests.push('create');
      channel = { id: 'draft', name: route.request().postDataJSON().name };
      return route.fulfill({ json: channel });
    }
    if (url.pathname === '/api/channels/draft/languages') {
      const episode = url.searchParams.get('episode');
      if (holdRead) {
        holdRead = false;
        await delayedRead.promise;
        return route.fulfill({ json: { revision: 'old', policy: defaults } });
      }
      if (route.request().method() === 'PUT') {
        const { policy, revision } = route.request().postDataJSON();
        assert.equal(revision, 'abc');
        if (rejectSave) {
          rejectSave = false;
          return route.fulfill({ status: 400, json: { error: '目标语言无效' } });
        }
        if (episode) override = policy === 'inherit' ? null : policy;
        else defaults = policy;
      }
      return route.fulfill({ json: { revision: 'abc', inherited: !!episode && !override,
        recent: episode ? { job: 9, revision: 'abc', status: 'pending', blocked: [], skipped: [],
          actions: [{ kind: 'metadata', field: 'title', language: 'fr', value: '<b>Bonjour</b>' }] } : null,
        policy: (episode && override) || defaults } });
    }
    if (url.pathname === '/api/channels/draft/proxy') {
      channelRequests.push('proxy');
      channel.proxy = { configured: true, enabled: true };
      return route.fulfill({ json: { proxy: channel.proxy } });
    }
    if (url.pathname === '/api/channels/draft' && route.request().method() === 'PATCH') {
      channelRequests.push('rename');
      channel.name = route.request().postDataJSON().name;
      return route.fulfill({ json: channel });
    }
    if (url.pathname === '/api/channels/draft/sync-name' && route.request().method() === 'POST') {
      channelRequests.push('sync-name');
      channel.name = 'YouTube 频道名';
      return route.fulfill({ json: { status: 'active', name: channel.name, avatarSynced: false } });
    }
    if (url.pathname === '/api/channels/draft/auth') {
      if (route.request().method() === 'POST') {
        channelRequests.push('authorize');
        channel.authJob = { status: 'pending' };
      } else if (authDone) {
        channel.authJob = { status: 'done' };
        channel.authorized = true;
      } else {
        channel.authJob = { status: 'pending', authUrl };
      }
      return route.fulfill({ json: { authJob: channel.authJob } });
    }
    if (url.pathname === '/api/channels/draft/episodes') {
      const older = { title: '更早的视频', youtube_video_id: 'older' };
      const episodes = Array.from({ length: 30 }, (_, index) => ({
        id: index + 1, title: index ? `同期视频 ${index}` : '演示视频', youtube_video_id: `video${index + 1}`,
      }));
      return route.fulfill({ json: url.searchParams.get('offset') === '30' ? [older] : [...episodes, older] });
    }
    if (url.pathname === '/api/channels/draft/videos/video1/comments') {
      const next = url.searchParams.get('pageToken') === 'second';
      return route.fulfill({ json: {
        comments: next
          ? [{ id: 'other', author: '另一位观众', text: '第二页' }]
          : [{ id: 'parent', author: '观众', text: '<b>评论原文</b>', reply_count: 1, can_reply: true }],
        next_page_token: next ? '' : 'second',
        youtube_channel_id: 'UCdemo',
      } });
    }
    if (url.pathname === '/api/channels/draft/comments/parent/replies') {
      if (route.request().method() === 'POST') {
        const { text } = route.request().postDataJSON();
        sentReplies.push(text);
        if (text === '发送中关闭') await heldReply;
        if (text === '结果未确认') return route.fulfill({ status: 409, json: {
          error: '回复发送结果待核实', code: 'REPLY_UNCONFIRMED',
        } });
        return route.fulfill({ json: { id: 'posted', text, author: '频道', author_channel_id: 'UCdemo' } });
      }
      return route.fulfill({ json: { comments: [{ id: 'previous', text: '已有回复' }] } });
    }
    if (url.pathname === '/api/channels/bundle/import') {
      const method = route.request().method();
      if (url.searchParams.has('dryRun')) {
        importRequests.push('upload');
        return route.fulfill({ json: { uploadId: 'staged', conflicts: [{ scope: 'channel', id: 'draft', label: '演示频道' }] } });
      }
      if (method === 'DELETE') {
        importRequests.push('discard');
        return route.fulfill({ json: { ok: true } });
      }
      assert.equal(url.searchParams.get('uploadId'), 'staged');
      importRequests.push(route.request().postDataJSON().channels);
      return route.fulfill({ json: { summary: { channelsOverwritten: 1 } } });
    }
    if (url.pathname === '/api/channels/bundle/export') {
      return route.fulfill({ contentType: 'application/zip', headers: { 'Content-Disposition': 'attachment' }, body: route.request().method() === 'HEAD' ? '' : 'zip fixture' });
    }
    if (url.pathname === '/api/channels/assets/tree') {
      return route.fulfill({ json: { dirCount: 1, fileCount: 1, roots: [{ label: '共享目录', scope: 'shared', relPath: 'shared', exists: true, children: [
        { name: '立绘', relPath: 'shared/立绘', type: 'dir', children: [{ name: 'a.png', relPath: 'shared/立绘/a.png', type: 'file', size: 1, mime: 'image/png' }] },
      ] }] } });
    }
    if (url.pathname === '/api/channels/assets/open') {
      openedAssets.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    if (url.pathname === '/api/channels/assets') {
      const category = url.searchParams.get('category');
      if (category === 'character') await heldFilter;
      return route.fulfill({ json: { assets: [asset(category === 'character' ? 'outdated' : 'visible')] } });
    }
    if (url.pathname === '/api/channels/assets/upload') {
      const filename = decodeURIComponent(route.request().headers()['x-file-name']);
      uploads.push(filename);
      if (filename === 'first.png') {
        await heldUpload;
        return route.fulfill({ status: 400, json: { error: '故意失败' } });
      }
      return route.fulfill({ json: { asset: asset(filename) } });
    }
    if (url.pathname === '/api/channels/assets/visible' && route.request().method() === 'PATCH') {
      return categoryFails ? route.fulfill({ status: 503, json: { error: '分类保存失败' } }) : route.fulfill({ json: {} });
    }
    if (url.pathname === '/api/channels/assets/audit') {
      return route.fulfill({ json: { orphans: [{ name: '旧素材', channel_id: 'old' }], missing: [], unassigned: [], unreferenced: ['/managed/orphan'] } });
    }
    if (url.pathname === '/api/channels/assets/cleanup') {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { files: [{ path: '/managed/orphan' }], confirmation: 'a'.repeat(64) } });
      }
      cleanupRequests.push(route.request().postDataJSON());
      return route.fulfill({ json: { removed: ['/managed/orphan'], warnings: [] } });
    }
    try {
      return await route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
        body: await readPublicAsset(url.pathname) });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { setupChannels } = await import('/components/channels/channels.js');
    window.messages = [];
    setupChannels({ fishAudio: true, elevenLabs: true, $: selector => document.querySelector(selector), toast: value => window.messages.push(String(value)) });
    document.documentElement.dataset.videoTools = 'on';
    document.querySelector('#channels-open').click();
    document.querySelector('[data-tab=assets]').click();
  });
  const category = page.locator('#asset-filter-category');
  await category.selectOption('character');
  const late = page.waitForResponse(response => response.url().includes('category=character'));
  await category.selectOption('bgm');
  const assets = page.locator('#channel-assets-list');
  await assets.getByText('visible', { exact: true }).waitFor();
  oldFilter();
  await late;
  // A click folds a directory and opens a file, on the system instead of in the browser.
  const directory = page.locator('.asset-tree-dir'), directoryHead = directory.locator('.asset-tree-dir-head'), treeFile = page.locator('.asset-tree-file');
  await treeFile.waitFor();
  const rightEdge = (locator, text) => locator.evaluate((node, text) => node.getBoundingClientRect().right - (text ? parseFloat(getComputedStyle(node).paddingRight) : 0), text);
  const near = (a, b) => Math.abs(a - b) < 1;
  assert.ok(near(await rightEdge(treeFile.locator('.asset-tree-meta')), await rightEdge(directoryHead.locator('.asset-tree-meta'))), 'sizes line up with item counts');
  assert.ok(near(await rightEdge(directoryHead.locator('button'), true), await rightEdge(page.locator('.asset-tree-root-head button'), true)), 'the open buttons line up');
  await treeFile.click();
  await page.waitForTimeout(600); // Longer than a double click.
  await treeFile.dblclick();
  await treeFile.press('Enter');
  await directoryHead.locator('.asset-tree-name').click();
  assert.equal(await directory.getAttribute('open'), null);
  await directoryHead.locator('.asset-tree-name').click();
  assert.notEqual(await directory.getAttribute('open'), null);
  await directoryHead.getByRole('button', { name: '打开' }).click();
  assert.notEqual(await directory.getAttribute('open'), null, 'the button does not fold');
  await page.locator('.asset-tree-root-head button').click();
  await assets.locator('.asset-card-preview').click();
  await page.locator('#asset-open-dir-btn').click();
  await page.waitForFunction(() => !document.querySelector('#asset-open-dir-btn').disabled);
  const image = { relPath: 'shared/立绘/a.png' }, folder = { relPath: 'shared/立绘' };
  assert.deepEqual(openedAssets, [image, image, image, folder, { relPath: 'shared' }, { id: 'visible' }, {}]);
  assert.equal(page.context().pages().length, 1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await assets.getByText('outdated').count(), 0);

  // A category that was not saved must not stay selected.
  const assetCategory = assets.locator('[data-asset-cat-select="visible"]');
  const savedCategory = await assetCategory.inputValue();
  const nextCategory = await assetCategory.locator('option').evaluateAll((options, saved) => options.find(o => o.value !== saved).value, savedCategory);
  await assetCategory.selectOption(nextCategory);
  await page.waitForFunction(() => window.messages.some(message => message.includes('分类保存失败')));
  assert.equal(await assetCategory.inputValue(), savedCategory);
  categoryFails = false;
  await assetCategory.selectOption(nextCategory);
  await page.waitForFunction(() => window.messages.some(message => message.includes('已归类为')));
  await assets.getByText('visible', { exact: true }).waitFor();
  await page.evaluate(() => { window.messages.length = 0; });

  await page.locator('#asset-open-add-btn').click();
  const input = page.locator('#asset-file-input');
  const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(name) });
  const firstRequest = page.waitForRequest(request => request.headers()['x-file-name'] === 'first.png');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#channel-asset-dropzone').press('Enter');
  await (await chooser).setFiles([file('first.png'), file('second.png')]);
  await firstRequest;
  await input.setInputFiles(file('third.png'));
  assert.deepEqual(uploads, ['first.png']);
  await page.locator('#asset-add-close').click();
  await page.locator('#asset-open-add-btn').click();
  await page.locator('#asset-input-notes').fill('新窗口备注');
  firstUpload();
  await page.waitForFunction(() => window.messages.length === 2);
  assert.deepEqual(uploads, ['first.png', 'second.png', 'third.png']);
  assert.equal(await page.locator('#asset-input-notes').inputValue(), '新窗口备注');
  assert.match((await page.evaluate(() => window.messages))[0], /已导入 1\/2/);
  await page.locator('#asset-add-close').click();
  await page.locator('#asset-maintenance summary').click();
  await page.locator('#asset-audit').click();
  await page.locator('#asset-audit-results').getByText('孤儿：旧素材（old）').waitFor();
  assert.equal(await page.locator('#asset-transfer-source').inputValue(), 'old');
  await page.locator('#asset-cleanup').click();
  const dialog = page.getByRole('dialog', { name: '清理无引用托管副本' });
  await dialog.getByText('/managed/orphan').waitFor();
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(cleanupRequests, []);
  await page.locator('#asset-cleanup').click();
  await dialog.getByRole('button', { name: '永久清理' }).click();
  await page.waitForFunction(() => window.messages.some(message => message.includes('已清理 1')));
  assert.deepEqual(cleanupRequests, [{ confirmation: 'a'.repeat(64) }]);
  await page.getByRole('tab', { name: '频道列表' }).click();
  await page.getByRole('button', { name: '+ 新建频道' }).click();
  const create = page.getByRole('dialog', { name: '新建频道' });
  await create.getByLabel('频道名称').fill('演示频道');
  await create.getByRole('button', { name: '创建并配置代理' }).click();
  const card = page.locator('[data-channel-id=draft]');
  await card.getByText('演示频道').waitFor();
  assert.equal(await card.locator('[data-action=auth]').count(), 0);
  await card.locator('[data-action=voice-toggle]').click();
  assert.equal(await card.getByLabel('配音模型').inputValue(), 's1');
  await card.getByLabel('配音引擎').selectOption('elevenlabs');
  assert.equal(await card.getByLabel('配音模型').inputValue(), 'eleven_multilingual_v2');
  await card.locator('[data-action=voice-toggle]').click();

  const languageButton = card.getByRole('button', { name: '字幕与翻译' });
  const read = page.waitForRequest(req => req.url().endsWith('/draft/languages'));
  await languageButton.click();
  await read;
  await page.keyboard.press('Escape');
  await languageButton.waitFor();
  assert.ok(await languageButton.evaluate(el => el === document.activeElement));
  await languageButton.click();
  const languages = page.getByRole('dialog', { name: '字幕与翻译' });
  assert.equal(await languages.getByLabel('允许上传翻译字幕').isDisabled(), true);
  assert.equal(await languages.getByText('恢复频道设置').isVisible(), false);
  await languages.getByLabel('翻译字幕模式').selectOption('draft');
  delayedRead.resolve();
  await languages.getByLabel('翻译字幕目标语言').fill('zh-Hant， en');
  await languages.getByLabel('允许上传翻译字幕').click();
  await languages.getByText('保存频道设置').click();
  await languages.getByText('目标语言无效').waitFor();
  assert.equal(await languages.getByLabel('翻译字幕目标语言').inputValue(), 'zh-Hant， en');
  await languages.getByText('保存频道设置').click();
  await languages.waitFor({ state: 'hidden' });
  assert.deepEqual(defaults.subtitles, { mode: 'draft', publish: true, languages: ['zh-Hant', 'en'] });
  assert.equal(defaults.metadata.publish, false);

  const nodes = [8080, 8081].map(server_port => ({ type: 'http', server: '127.0.0.1', server_port }));
  await card.locator('[data-proxy-file]').setInputFiles({
    name: 'proxy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(nodes)),
  });
  const selector = card.getByLabel('选择代理节点');
  await selector.waitFor();
  const proxyInput = card.locator('textarea[data-proxy-uri]');
  assert.equal(JSON.parse(await proxyInput.inputValue()).server_port, 8080);
  await selector.selectOption({ index: 1 });
  assert.equal(JSON.parse(await proxyInput.inputValue()).server_port, 8081);
  await card.getByRole('button', { name: '保存代理' }).click();
  await card.getByRole('button', { name: '授权', exact: true }).click();
  await card.getByRole('button', { name: '复制授权链接' }).click();
  assert.equal(await card.getByLabel('授权链接').inputValue(), authUrl);
  assert.equal(await page.evaluate(() => window.copiedAuthUrl), authUrl);
  assert.deepEqual(await page.evaluate(() => window.openedAuthWindows), []);
  authDone = true;
  await card.getByText('已授权', { exact: true }).waitFor();
  assert.equal(await card.getByRole('button', { name: '同步名称和头像' }).count(), 0);
  const rename = page.getByRole('dialog', { name: '修改频道名称' });
  await card.getByRole('button', { name: '改名' }).click();
  await rename.getByLabel('频道名称').fill('手动改名');
  await rename.getByRole('button', { name: '保存', exact: true }).click();
  await card.getByText('手动改名', { exact: true }).waitFor();
  await card.getByRole('button', { name: '改名' }).click();
  await rename.getByRole('button', { name: '同步名称和头像' }).click();
  await page.waitForFunction(() => window.messages.includes('频道名称已同步：YouTube 频道名；头像没有取到，可稍后再试'));
  await card.getByText('YouTube 频道名', { exact: true }).waitFor();
  assert.deepEqual(channelRequests, ['create', 'proxy', 'authorize', 'rename', 'sync-name']);
  await card.getByRole('button', { name: '记忆', exact: true }).click();
  await card.getByRole('button', { name: '加载更早视频' }).click();
  await card.getByText('更早的视频', { exact: true }).waitFor();
  assert.equal(await card.getByRole('button', { name: '加载更早视频' }).count(), 0);
  const commentsOpener = card.locator('.channel-episode-item').filter({
    has: page.getByText('演示视频', { exact: true }),
  }).getByRole('button', { name: '评论', exact: true });
  await page.evaluate(async () => (await import('/ui/select.js')).initSelects());
  const perEpisode = card.locator('[data-action=languages][data-episode="1"]');
  await perEpisode.click();
  await languages.getByText(/本期沿用频道设置/).waitFor();
  await languages.getByText(/最近任务 #9/).click();
  await languages.getByText('<b>Bonjour</b>', { exact: true }).waitFor();
  assert.equal(await languages.getByText('恢复频道设置').isVisible(), false);
  const translationMode = languages.getByRole('button', { name: '翻译字幕模式' });
  assert.equal(await translationMode.innerText(), '允许生成草稿');
  await translationMode.click();
  await page.getByRole('option', { name: '关闭', exact: true }).click();
  await languages.getByText('仅保存到本期').click();
  await languages.waitFor({ state: 'hidden' });
  assert.equal(override.subtitles.publish, false);
  assert.equal(defaults.subtitles.publish, true);
  await perEpisode.click();
  await languages.getByText('恢复频道设置').click();
  await languages.waitFor({ state: 'hidden' });
  assert.equal(override, null);
  await commentsOpener.click();
  const commentsDialog = page.getByRole('dialog', { name: '视频评论' });
  await commentsDialog.getByText('<b>评论原文</b>', { exact: true }).waitFor();
  await commentsDialog.getByRole('button', { name: '加载更多', exact: true }).click();
  await commentsDialog.getByText('第二页', { exact: true }).waitFor();
  await commentsDialog.getByRole('button', { name: '查看回复（1）' }).click();
  await commentsDialog.getByText('已有回复', { exact: true }).waitFor();
  await commentsDialog.getByRole('button', { name: '回复', exact: true }).click();
  await commentsDialog.getByRole('textbox', { name: '回复 观众' }).fill('谢谢反馈');
  assert.deepEqual(sentReplies, []);
  await commentsDialog.getByRole('button', { name: '以YouTube 频道名身份发送' }).click();
  await commentsDialog.getByText('谢谢反馈', { exact: true }).waitFor();
  assert.deepEqual(sentReplies, ['谢谢反馈']);
  await commentsDialog.getByRole('button', { name: '回复', exact: true }).click();
  await commentsDialog.getByRole('textbox', { name: '回复 观众' }).fill('结果未确认');
  const sendReply = commentsDialog.getByRole('button', { name: '以YouTube 频道名身份发送' });
  await sendReply.click();
  await commentsDialog.getByText('回复发送结果待核实', { exact: true }).waitFor();
  assert.equal(await sendReply.isDisabled(), true);
  await commentsDialog.getByRole('button', { name: '刷新回复' }).click();
  await commentsDialog.getByText('请核对已有回复，再决定是否重新发送。', { exact: true }).waitFor();
  assert.equal(await sendReply.isEnabled(), true);
  assert.deepEqual(sentReplies, ['谢谢反馈', '结果未确认']);
  await commentsDialog.getByRole('textbox', { name: '回复 观众' }).fill('发送中关闭');
  const sending = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/replies'));
  await sendReply.click();
  await sending;
  await page.keyboard.press('Escape');
  await commentsOpener.click();
  await commentsDialog.getByRole('button', { name: '回复', exact: true }).click();
  await commentsDialog.getByRole('textbox', { name: '回复 观众' }).fill('发送中关闭');
  await sendReply.click();
  await commentsDialog.getByText('这条评论已有回复正在发送', { exact: true }).waitFor();
  const replyResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/replies'));
  finishReply();
  await replyResponse;
  assert.deepEqual(sentReplies, ['谢谢反馈', '结果未确认', '发送中关闭']);

  await page.keyboard.press('Escape');
  await commentsDialog.waitFor({ state: 'hidden' });
  assert.equal(await commentsOpener.evaluate(button => button === document.activeElement), true);
  const exportButton = page.getByRole('button', { name: '导出全量' });
  const exportModal = page.getByRole('dialog', { name: '导出频道备份' });
  await exportButton.click();
  const channelToggle = exportModal.getByRole('switch', { name: 'YouTube 频道名 (draft)' });
  await channelToggle.waitFor({ timeout: 3000 });
  assert.equal(await channelToggle.isChecked(), true);
  await exportModal.getByRole('switch', { name: '全选', exact: true }).click();
  assert.equal(await channelToggle.isChecked(), false);
  await exportModal.getByRole('switch', { name: '全选', exact: true }).click();
  assert.equal(await channelToggle.isChecked(), true);
  await exportModal.getByRole('button', { name: '取消', exact: true }).click();
  await exportModal.waitFor({ state: 'hidden' });
  await exportButton.click();
  const exportRequest = page.waitForRequest(request => request.method() === 'HEAD' && new URL(request.url()).pathname === '/api/channels/bundle/export');
  const download = page.waitForEvent('download');
  await exportModal.getByRole('button', { name: '导出', exact: true }).click();
  assert.equal(new URL((await exportRequest).url()).searchParams.get('channelIds'), 'draft');
  assert.match((await download).suggestedFilename(), /^fox-channels-YouTube 频道名-\d{4}-\d{2}-\d{2}\.zip$/);
  await exportModal.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    const id = '5dcf9255-57e2-4bd5-847f-65ac377718bc';
    if (!crypto.randomUUID) crypto.randomUUID = () => id;
    window.foxDesktop = {
      channelDownloads: {
        onProgress(callback) {
          window.reportDownload = callback;
          return () => { window.reportDownload = null; };
        },
        cancel(id) { window.cancelledDownload = id; },
      },
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      const url = new URL(this.href);
      if (url.searchParams.has('downloadId')) window.pendingDownload = url.searchParams.get('downloadId');
      else click.call(this);
    };
  });
  await exportButton.click();
  await exportModal.getByRole('button', { name: '导出', exact: true }).click();
  await page.waitForFunction(() => window.pendingDownload);
  await page.evaluate(() => window.reportDownload({
    id: window.pendingDownload, state: 'progressing', received: 25, total: 100,
  }));
  await exportModal.getByRole('button', { name: '导出中 25%' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.cancelledDownload), await page.evaluate(() => window.pendingDownload));
  await exportModal.waitFor({ state: 'hidden' });
  await exportButton.click();
  await page.keyboard.press('Escape');
  await exportModal.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.locator('#channels-modal').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('#channels-modal').waitFor({ state: 'hidden' });
  const statusReloaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels/status');
  await page.locator('#channels-open').click();
  await statusReloaded;
  await page.waitForFunction(() => document.querySelector('#channels-status-note').textContent !== '正在加载频道桥接状态…');
  await exportButton.click();
  await page.evaluate(() => {
    document.documentElement.dataset.videoTools = 'off';
    window.dispatchEvent(new CustomEvent('fox:video-tools-changed', { detail: { enabled: false } }));
  });
  await exportModal.waitFor({ state: 'hidden', timeout: 3000 });
  await page.locator('#channels-modal').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.videoTools = 'on'; });
  await page.locator('#channels-open').click();
  assert.equal(await exportButton.isVisible(), true);
  const bundleInput = page.locator('#channel-bundle-file');
  const backup = { name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture') };
  const conflict = page.locator('#channel-conflict-modal');
  await bundleInput.setInputFiles(backup);
  await conflict.waitFor();
  const discarded = page.waitForResponse(response => response.request().method() === 'DELETE');
  await page.keyboard.press('Escape');
  await discarded;
  await conflict.waitFor({ state: 'hidden' });
  await bundleInput.setInputFiles(backup);
  await conflict.getByRole('button', { name: '覆盖', exact: true }).click();
  await page.waitForFunction(() => window.messages.some(message => message.includes('导入完成')));
  assert.deepEqual(importRequests.slice(0, 4), ['upload', 'discard', 'upload', { draft: 'overwrite' }]);
  assert.deepEqual(errors, []);
  console.log('PASS browser: asset maintenance and channel creation, proxy setup, authorization polling, video comments and ZIP export');
} finally { await releaseBrowser(); }
