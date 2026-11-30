'use strict';
// 仅使用真实登录协议的虚构账号和专用测试库随机空间，不连接正式数据。
// 从项目根目录运行：npm run build && node tests/browser/comment-withdraw.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_DUAL: '0', GUOQI_TODAY: '2026-11-26' } });
  const call = server.rawCall;
  const get = async (who, url) => ok(await call(who, 'GET', url));
  const password = '虚构评论撤回测试密码1234';
  const names = { owner: '虚构评论发起人', colleague: '虚构评论协作者' };
  const phones = { owner: '13900009601', colleague: '13900009602' };
  const evidence = path.resolve(__dirname, '../../test-results/comment-withdraw');
  const errors = [], failedRequests = [];
  const ids = {};
  let browser, pageA, pageB, original, corrected, reply, correctedReply, reposted, originalNoticeId, correctedReplyNoticeId;
  let originalNote, correctedNote, replyNote, correctedReplyNote;
  const item = (page, event) => page.locator(`[data-event-seq="${event.seq}"]`);
  const editForm = page => page.locator('[data-comment-edit-form]');
  const notice = (page, id) => page.locator(`[data-notification-id="${id}"]`);
  const findEvent = async (who, id) => (await get(who, `/api/events?goal=${ids.goal}&limit=100`)).items.find(event => event.refId === id);
  async function pageFor(who) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => {
      if (!request.url().includes('/api/stream') && request.failure()?.errorText !== 'net::ERR_ABORTED') failedRequests.push(request.url().replace(server.origin, '') + ': ' + request.failure()?.errorText);
    });
    await page.goto(server.origin);
    await page.locator('[name=phone]').fill(phones[who]);
    await page.locator('[name=password]').fill(password);
    await page.locator('[type=submit]').click();
    await page.waitForSelector('.page.home');
    return page;
  }
  async function goalPage(page) {
    if (await page.locator('.notifications').count() > 0) {
      await page.locator('.notif-close').click();
    }
    await page.goto(`${server.origin}/#/g/${ids.goal}/feed?month=2026-11`);
    await expect(page.locator('.comment-box')).toBeVisible();
  }
  async function homePage(page) {
    await page.goto(`${server.origin}/#/?month=2026-11`);
    if (await page.locator('.notifications').count() === 0) {
      await page.locator('[data-notif-toggle]').click();
    }
    await expect(page.locator('.notifications')).toBeVisible();
  }
  async function assertPlaceholder(page, event, hiddenNote, own) {
    const row = item(page, event);
    await expect(row).toHaveClass(/comment-withdrawn/);
    await expect(row).toContainText('撤回');
    await expect(row.locator('blockquote, .mention-text, .reaction-summary, [data-comment-withdraw]')).toHaveCount(0);
    await expect(row).not.toContainText(hiddenNote);
    await expect(row.locator('[data-comment-rewrite]')).toHaveCount(own ? 1 : 0);
  }
  async function rewrite(page, source, suffix) {
    await item(page, source).locator('[data-comment-rewrite]').click();
    const form = editForm(page);
    await expect(form).toBeVisible();
    const editor = form.locator('textarea[aria-label="修改评论内容"]');
    await expect(editor).toHaveValue(source.data.note);
    await editor.fill(source.data.note + suffix);
    const note = (await editor.inputValue()).trim();
    const responsePromise = page.waitForResponse(response => response.url().endsWith(`/api/checkins/${source.refId}/rewrite`) && response.request().method() === 'POST');
    await form.locator('[data-comment-edit-send]').click();
    const response = await responsePromise;
    const data = await response.json();
    assert.equal(response.status(), 200, data.error);
    assert.equal(data.result.rewrittenFrom, source.refId);
    await expect(editForm(page)).toHaveCount(0);
    const event = await findEvent(source.actorId === ids.owner ? 'owner' : 'colleague', data.result.id);
    assert.ok(event, '更正后产生新的评论事件');
    assert.equal(event.data.note, note);
    return event;
  }
  async function withdraw(page, event) {
    await item(page, event).locator('[data-comment-withdraw]').click();
    const dialog = page.locator('dialog[open]').last();
    await expect(dialog).toBeVisible();
    const responsePromise = page.waitForResponse(response => response.url().endsWith(`/api/checkins/${event.refId}/void`) && response.request().method() === 'POST');
    await dialog.locator('[data-ok]').click();
    const response = await responsePromise;
    const data = await response.json();
    assert.equal(response.status(), 200, data.error);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
  try {
    fs.mkdirSync(evidence, { recursive: true });
    const passed = await run('评论撤回、更正与重新发送浏览器闭环', [
      ['真实协议准备两位虚构账号和有数字的协作目标', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'), 'utf8')).token;
        ids.owner = ok(await call('owner', 'POST', '/api/setup', { name: names.owner, phone: phones.owner, password, setupToken })).data.me.id;
        ids.colleague = ok(await call('owner', 'POST', '/api/users', { name: names.colleague, phone: phones.colleague })).result.id;
        const activation = ok(await call('owner', 'POST', `/api/admin/users/${ids.colleague}/activation`, {}));
        const token = new URLSearchParams(activation.result.path.split('?')[1]).get('token');
        ok(await call('activation', 'POST', '/api/account/activate', { token, password }));
        ok(await call('colleague', 'POST', '/api/login', { phone: phones.colleague, password }));
        ids.goal = ok(await call('owner', 'POST', '/api/goals', { scope: 'company', kind: 'measure', title: '虚构评论更正协作目标', unit: '份', target: 100, startDate: '2026-11-01', endDate: '2026-11-30', memberIds: [ids.colleague] })).result.id;
        const progress = ok(await call('owner', 'POST', `/api/goals/${ids.goal}/checkins`, { id: 'c-' + crypto.randomUUID(), value: 5, note: '虚构数字进展保持原入口', date: '2026-11-26' })).result;
        ids.progress = progress.id;
        browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
        pageA = await pageFor('owner');
        pageB = await pageFor('colleague');
      }],
      ['评论发起者可撤回或更正；协作者和数字进展没有这些文字评论操作', async () => {
        await goalPage(pageA);
        const editor = pageA.locator('.comment-box textarea[aria-label="评论内容"]');
        await editor.fill(`@${names.colleague}`);
        const candidate = pageA.locator(`[role=option][data-user-id="${ids.colleague}"]`);
        await expect(candidate).toBeVisible();
        await candidate.click();
        await expect(pageA.locator('[role=listbox]')).toHaveCount(0);
        await expect.poll(() => editor.evaluate(element => element.selectionStart === element.value.length)).toBe(true);
        await editor.fill((await editor.inputValue()) + '虚构样品十份，请留意查收。');
        originalNote = (await editor.inputValue()).trim();
        const sent = pageA.waitForResponse(response => response.url().endsWith(`/api/goals/${ids.goal}/checkins`) && response.request().method() === 'POST');
        await pageA.locator('.comment-box [data-act=send-comment]').click();
        const response = await sent;
        const payload = await response.json();
        assert.equal(response.status(), 200, payload.error);
        original = await findEvent('owner', payload.result.id);
        assert.ok(original && original.data.comment);
        await expect(item(pageA, original).locator('[data-comment-withdraw]')).toBeVisible();
        await expect(item(pageA, original).locator('[data-comment-rewrite]')).toBeVisible();
        const progress = await findEvent('owner', ids.progress);
        await expect(item(pageA, progress)).toContainText('虚构数字进展保持原入口');
        await expect(item(pageA, progress).locator('[data-comment-withdraw], [data-comment-rewrite]')).toHaveCount(0);
        const received = (await get('colleague', '/api/notifications')).items.find(entry => entry.kind === 'mention' && entry.event.seq === original.seq);
        assert.ok(received);
        originalNoticeId = received.id;
        await homePage(pageB);
        await expect(notice(pageB, originalNoticeId)).toBeVisible();
        await goalPage(pageB);
        await expect(item(pageB, original).locator('blockquote')).toHaveText(originalNote);
        await expect(item(pageB, original).locator('[data-comment-withdraw], [data-comment-rewrite]')).toHaveCount(0);
        assert.equal((await call('colleague', 'POST', `/api/checkins/${original.refId}/rewrite`, { id: 'c-' + crypto.randomUUID(), note: '虚构越权更正应被拒绝', mentions: [] })).status, 403);
        await homePage(pageB);
      }],
      ['取消预填更正草稿不撤回原评论，也不丢失结构化提及', async () => {
        await item(pageA, original).locator('[data-comment-rewrite]').click();
        const form = editForm(pageA);
        const editor = form.locator('textarea[aria-label="修改评论内容"]');
        await expect(editor).toHaveValue(originalNote);
        const mentions = JSON.parse(await form.locator('.mention-editor input[type=hidden]').inputValue());
        assert.deepEqual(mentions.map(mention => mention.userId), [ids.colleague]);
        await editor.press('End');
        await editor.pressSequentially(' 这一段取消后不发送');
        await form.locator('[data-comment-edit-cancel]').click();
        await expect(editForm(pageA)).toHaveCount(0);
        await expect(item(pageA, original).locator('blockquote')).toHaveText(originalNote);
        const stored = await server.database.one('SELECT note,voided_at FROM checkins WHERE id=?', original.refId);
        assert.equal(stored.note, originalNote);
        assert.equal(stored.voided_at, null);
        await expect(notice(pageB, originalNoticeId)).toBeVisible();
      }],
      ['发送更正原子替换评论，旧通知消失，新提及正确送达且历史保留', async () => {
        corrected = await rewrite(pageA, original, ' 更正：应为十二份，请按更正后的数量查收。');
        correctedNote = corrected.data.note;
        assert.deepEqual(corrected.data.mentions.map(mention => mention.userId), [ids.colleague]);
        await assertPlaceholder(pageA, original, originalNote, true);
        await expect(item(pageA, corrected).locator('blockquote')).toHaveText(correctedNote);
        const received = (await get('colleague', '/api/notifications')).items;
        assert.equal(received.some(entry => entry.event.seq === original.seq), false);
        const fresh = received.find(entry => entry.kind === 'mention' && entry.event.seq === corrected.seq);
        assert.ok(fresh);
        await expect(notice(pageB, originalNoticeId)).toHaveCount(0);
        await expect(notice(pageB, fresh.id)).toContainText(correctedNote);
        const publicOld = (await get('colleague', `/api/events?event=${original.seq}`)).items[0];
        assert.equal(publicOld.data.voided, true);
        assert.equal(publicOld.data.note, '');
        assert.deepEqual(publicOld.data.mentions, []);
        assert.equal((await get('owner', `/api/events?event=${original.seq}`)).items[0].data.note, originalNote);
        const history = await server.database.one('SELECT note,voided_at FROM checkins WHERE id=?', original.refId);
        assert.equal(history.note, originalNote);
        assert.ok(history.voided_at);
        assert.equal((await server.database.one('SELECT note FROM checkins WHERE id=?', corrected.refId)).note, correctedNote);
        await goalPage(pageB);
        await assertPlaceholder(pageB, original, originalNote, false);
        await expect(item(pageB, corrected).locator('blockquote')).toHaveText(correctedNote);
      }],
      ['文字回复可自行更正且保留原回复关系；双方不能撤回对方的评论', async () => {
        await item(pageB, corrected).locator('[data-reply-open]').click();
        await item(pageB, corrected).locator('[data-reply-text]').click();
        replyNote = '虚构回复：样品已收到，明天拍摄。';
        await item(pageB, corrected).locator('.reply-composer textarea[aria-label="回复内容"]').fill(replyNote);
        const sent = pageB.waitForResponse(response => response.url().endsWith(`/api/goals/${ids.goal}/checkins`) && response.request().method() === 'POST');
        await item(pageB, corrected).locator('[data-reply-send]').click();
        const response = await sent;
        const payload = await response.json();
        assert.equal(response.status(), 200, payload.error);
        reply = await findEvent('colleague', payload.result.id);
        assert.equal(reply.data.replyTo, corrected.seq);
        await expect(item(pageB, reply).locator('[data-comment-withdraw]')).toBeVisible();
        await expect(item(pageA, reply).locator('blockquote')).toHaveText(replyNote);
        await expect(item(pageA, reply).locator('[data-comment-withdraw], [data-comment-rewrite]')).toHaveCount(0);
        assert.equal((await call('owner', 'POST', `/api/checkins/${reply.refId}/void`, {})).status, 403);
        correctedReply = await rewrite(pageB, reply, ' 更正：改为后天拍摄。');
        correctedReplyNote = correctedReply.data.note;
        assert.equal(correctedReply.data.replyTo, corrected.seq);
        await assertPlaceholder(pageB, reply, replyNote, true);
        await homePage(pageA);
        const received = (await get('owner', '/api/notifications')).items;
        assert.equal(received.some(entry => entry.event.seq === reply.seq), false);
        const fresh = received.find(entry => entry.kind === 'reply' && entry.event.seq === correctedReply.seq);
        assert.ok(fresh && fresh.sourceEvent.seq === corrected.seq);
        correctedReplyNoticeId = fresh.id;
        await expect(notice(pageA, correctedReplyNoticeId)).toContainText(correctedReplyNote);
        await pageA.screenshot({ path: path.join(evidence, 'corrected-reply-notification-1366.png'), fullPage: false });
      }],
      ['原作者撤回文字回复和评论后，两边只见占位且相应通知消失', async () => {
        await withdraw(pageB, correctedReply);
        await assertPlaceholder(pageB, correctedReply, correctedReplyNote, true);
        await expect(notice(pageA, correctedReplyNoticeId)).toHaveCount(0);
        await goalPage(pageA);
        await assertPlaceholder(pageA, correctedReply, correctedReplyNote, false);
        await withdraw(pageA, corrected);
        await assertPlaceholder(pageA, corrected, correctedNote, true);
        await assertPlaceholder(pageB, corrected, correctedNote, false);
        for (const [who, event, text] of [['owner', corrected, correctedNote], ['colleague', correctedReply, correctedReplyNote]]) {
          const history = await server.database.one('SELECT note,voided_at FROM checkins WHERE id=?', event.refId);
          assert.equal(history.note, text);
          assert.ok(history.voided_at);
          const other = who === 'owner' ? 'colleague' : 'owner';
          const hidden = (await get(other, `/api/events?event=${event.seq}`)).items[0];
          assert.equal(hidden.data.note, '');
          assert.deepEqual(hidden.data.mentions, []);
        }
        await homePage(pageB);
        assert.equal((await get('colleague', '/api/notifications')).items.some(entry => [original.seq, corrected.seq].includes(entry.event.seq)), false);
        await pageA.screenshot({ path: path.join(evidence, 'withdrawn-comments-1366.png'), fullPage: false });
      }],
      ['手机可重新编辑已撤回评论并发送，双方刷新后保持正确且无横向溢出', async () => {
        await pageA.setViewportSize({ width: 390, height: 844 });
        await pageB.setViewportSize({ width: 390, height: 844 });
        await goalPage(pageA);
        const source = { ...corrected, data: { ...corrected.data, note: correctedNote } };
        await expect(item(pageA, source).locator('[data-comment-rewrite]')).toContainText('重新编辑');
        await item(pageA, source).locator('[data-comment-rewrite]').click();
        await expect(editForm(pageA).locator('textarea[aria-label="修改评论内容"]')).toHaveValue(correctedNote);
        await expect(editForm(pageA).locator('[data-comment-edit-send]')).toBeVisible();
        assert.ok(await pageA.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '手机编辑草稿无横向溢出');
        await pageA.screenshot({ path: path.join(evidence, 'rewrite-draft-390.png'), fullPage: false });
        await editForm(pageA).locator('[data-comment-edit-cancel]').click();
        reposted = await rewrite(pageA, source, ' 重新发送：请以本条为准。');
        await expect(item(pageA, reposted).locator('blockquote')).toHaveText(reposted.data.note);
        const fresh = (await get('colleague', '/api/notifications')).items.find(entry => entry.event.seq === reposted.seq);
        assert.ok(fresh, '撤回后重发重新产生提及通知');
        if (await pageB.locator('.notifications').count() === 0) await pageB.locator('[data-notif-toggle]').click();
        await expect(notice(pageB, fresh.id)).toContainText(reposted.data.note);
        for (const page of [pageA, pageB]) {
          await goalPage(page);
          await page.reload();
          await expect(item(page, reposted).locator('blockquote')).toHaveText(reposted.data.note);
          await assertPlaceholder(page, corrected, correctedNote, page === pageA);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '手机目标动态无横向溢出');
        }
        await pageA.screenshot({ path: path.join(evidence, 'reposted-comment-390.png'), fullPage: false });
        await expect(item(pageB, reposted).locator('[data-comment-withdraw], [data-comment-rewrite]')).toHaveCount(0);
        assert.equal((await server.database.one('SELECT COUNT(*) AS n FROM checkins WHERE id IN (?,?,?,?)', original.refId, corrected.refId, reply.refId, correctedReply.refId)).n, 4, '四条原始评论和回复均保留在流水中');
        assert.deepEqual(errors, [], '浏览器无脚本异常');
        assert.deepEqual(failedRequests, [], '浏览器无非预期资源失败');
      }]
    ]);
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ passed, screenshots: [1366, 390], errors, failedRequests, data: '仅专用测试库随机隔离空间与虚构账号；没有访问线上' }, null, 2) + '\n');
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
