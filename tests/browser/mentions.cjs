'use strict';
// 真实登录协议、随机测试隔离空间；本文件中的账号、目标和评论均为虚构。
// 从项目根目录运行：npm run build && node tests/browser/mentions.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_DUAL: '0', GUOQI_TODAY: '2026-11-25' } });
  let browser;
  const password = '虚构评论提及测试密码1234';
  const names = { owner: '虚构提及发起人', colleague: '虚构提及同事', outsider: '虚构无关同事' };
  const phones = { owner: '13900009501', colleague: '13900009502', outsider: '13900009503' };
  const ids = {};
  const evidence = path.resolve(__dirname, '../../test-results/mentions');
  const errors = [];
  const failedRequests = [];
  const coldLoadResults = [];
  const negativeProbe = process.env.GUOQI_PROBE_MISSING_VIEW_GUARD === '1';
  let pageA, pageB, commentId, commentSeq, mentionNote;
  const noticeWith = (page, text) => page.locator('[data-notification-id]').filter({ hasText: text }).first();
  const call = server.rawCall;
  const get = async (who, route) => ok(await call(who, 'GET', route));
  async function addMember(key) {
    ids[key] = ok(await call('owner', 'POST', '/api/users', { name: names[key], phone: phones[key] })).result.id;
    const activation = ok(await call('owner', 'POST', `/api/admin/users/${ids[key]}/activation`, {}));
    const token = new URLSearchParams(activation.result.path.split('?')[1]).get('token');
    ok(await call('activation', 'POST', '/api/account/activate', { token, password }));
    ok(await call(key, 'POST', '/api/login', { phone: phones[key], password }));
  }
  async function pageFor(key) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => {
      if (!request.url().includes('/api/stream') && request.failure()?.errorText !== 'net::ERR_ABORTED') failedRequests.push(request.url().replace(server.origin, '') + ': ' + request.failure()?.errorText);
    });
    await page.goto(server.origin);
    await page.locator('[name=phone]').fill(phones[key]);
    await page.locator('[name=password]').fill(password);
    await page.locator('[type=submit]').click();
    await page.waitForSelector('.page.home');
    return page;
  }
  async function openNotices(page) {
    if (await page.locator('.notifications').count() === 0) {
      await page.locator('[data-notif-toggle]').click();
    }
    await expect(page.locator('.notifications')).toBeVisible();
  }
  async function closeNotices(page) {
    if (await page.locator('.notifications').count() > 0) {
      await page.locator('.notif-close').click();
    }
    await expect(page.locator('.notifications')).toHaveCount(0);
  }
  async function gotoGoal(page, id, month = '2026-11') {
    await closeNotices(page);
    await page.goto(`${server.origin}/#/g/${id}/feed?month=${month}`);
    await page.waitForSelector('.comment-box');
  }
  async function chooseMention(page, editor, prefix = '请查收 ') {
    await editor.fill(`${prefix}@${names.colleague}`);
    const option = page.locator(`[role=option][data-user-id="${ids.colleague}"]`);
    await expect(option).toBeVisible();
    assert.equal(await page.locator(`[role=option][data-user-id="${ids.outsider}"]`).count(), 0, '无关同事不会出现在提及候选里');
    // 中文姓名使用搜索定位；确认候选后，通过键盘完成插入。
    await editor.press('ArrowDown');
    await editor.press('Enter');
    await expect(page.locator('[role=listbox]')).toHaveCount(0);
    await expect(editor).toHaveValue(new RegExp(`@${names.colleague}`));
    await expect.poll(() => editor.evaluate(element => element.selectionStart === element.value.length && element.selectionEnd === element.value.length), { message: '选人后光标回到提及文字末尾' }).toBe(true);
  }
  try {
    fs.mkdirSync(evidence, { recursive: true });
    const passed = await run('评论提及与反馈浏览器闭环', [
      ['准备真实协议的虚构账号和当月、历史月目标', async () => {
        const token = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'), 'utf8')).token;
        const setup = ok(await call('owner', 'POST', '/api/setup', { name: names.owner, phone: phones.owner, password, setupToken: token }));
        ids.owner = setup.data.me.id;
        await addMember('colleague');
        await addMember('outsider');
        for (const [key, startDate, endDate] of [['current', '2026-11-01', '2026-11-30'], ['history', '2026-10-01', '2026-10-31']]) {
          ids[key] = ok(await call('owner', 'POST', '/api/goals', {
            scope: 'company', kind: 'action', title: key === 'current' ? '虚构十一月样品寄送' : '虚构十月样品寄送',
            startDate, endDate, memberIds: [ids.colleague]
          })).result.id;
        }
        browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
        pageA = await pageFor('owner');
        pageB = await pageFor('colleague');
        await expect(pageB.locator('[data-notif-toggle]')).toBeVisible();
        assert.equal(await pageB.locator('.page.home .notifications').count(), 0, '我的主画布不再常驻消息流卡片');
        await openNotices(pageB);
      }],
      ['评论输入支持键盘选择 @ 同事，发送后原文高亮且对方实时收到通知', async () => {
        await gotoGoal(pageA, ids.current);
        const editor = pageA.locator('.comment-box textarea[aria-label="评论内容"]');
        await chooseMention(pageA, editor);
        await editor.press('End');
        await editor.pressSequentially('样品已寄出，请留意查收。');
        await expect(pageA.locator('[role=listbox]')).toHaveCount(0);
        mentionNote = await editor.inputValue();
        const responsePromise = pageA.waitForResponse(response => response.url().endsWith(`/api/goals/${ids.current}/checkins`) && response.request().method() === 'POST');
        await pageA.locator('.comment-box [data-act=send-comment]').click();
        const response = await responsePromise;
        const data = await response.json();
        assert.equal(response.status(), 200, data.error);
        commentId = data.result.id;
        const original = (await get('owner', `/api/events?goal=${ids.current}`)).items.find(event => event.refId === commentId);
        assert.ok(original);
        commentSeq = original.seq;
        assert.deepEqual(original.data.mentions.map(mention => mention.userId), [ids.colleague]);
        await expect(pageA.locator(`[data-key="ev-${commentSeq}"]`)).toContainText(`@${names.colleague}`);
        await expect(noticeWith(pageB, mentionNote.trim())).toBeVisible();
        assert.equal(new URLSearchParams(new URL(pageB.url()).hash.split('?')[1]).get('month'), '2026-11');
      }],
      ['历史月份目标的新提及仍出现在当月工作台，刷新后保留', async () => {
        const text = `@${names.colleague} 十月样品资料已补齐，请知悉。`;
        ok(await call('owner', 'POST', `/api/goals/${ids.history}/checkins`, { note: text, mentions: [{ userId: ids.colleague, start: 0, end: names.colleague.length + 1 }] }));
        await expect(noticeWith(pageB, '十月样品资料已补齐')).toBeVisible();
        await expect(pageB.locator(`[data-key="gc-${ids.history}"]`)).toHaveCount(0);
        await pageB.reload();
        await expect(pageB.locator('[data-notif-badge]')).toBeVisible();
        await openNotices(pageB);
        await expect(noticeWith(pageB, '十月样品资料已补齐')).toBeVisible();
        await expect(noticeWith(pageB, mentionNote.trim())).toBeVisible();
        assert.equal(new URLSearchParams(new URL(pageB.url()).hash.split('?')[1]).get('month'), '2026-11');
      }],
      ['回复候选为收到、赞、加油；选中后只显示实际反馈，原作者不能回复自己', async () => {
        const item = noticeWith(pageB, mentionNote.trim());
        await expect(item.locator('[data-reaction]')).toHaveCount(0);
        await item.locator('[data-reply-open]').click();
        const options = item.locator('.reply-options');
        await expect(options).toBeVisible();
        assert.deepEqual(await options.locator('[data-reaction]').evaluateAll(elements => elements.map(element => element.dataset.reaction)), ['get', 'like', 'cheer']);
        for (const [key, text] of [['get', '收到'], ['like', '赞'], ['cheer', '加油']]) {
          await expect(options.locator(`[data-reaction=${key}]`)).toContainText(text);
          await expect(options.locator(`[data-reaction=${key}] svg`)).toHaveCount(1);
        }
        await options.locator('[data-reaction=get]').click();
        await expect(item.locator('.reply-options')).toHaveCount(0);
        await expect(item.locator('.reaction-summary [data-reaction-result=get]')).toContainText(names.colleague);
        const ownComment = pageA.locator(`[data-key="ev-${commentSeq}"]`);
        await expect(ownComment.locator('.reaction-summary [data-reaction-result=get]')).toContainText(names.colleague);
        await expect(ownComment.locator('[data-reaction], [data-reply-open]')).toHaveCount(0);
        await expect(ownComment.locator('[data-reaction-result=like], [data-reaction-result=cheer]')).toHaveCount(0);
        const source = (await get('colleague', `/api/events?event=${commentSeq}`)).items.find(event => event.seq === commentSeq);
        assert.ok(source.reactions.some(reaction => reaction.key === 'get' && reaction.userIds.includes(ids.colleague)));
        await pageA.goto(`${server.origin}/#/?month=2026-11`);
        await openNotices(pageA);
        const resultNotice = noticeWith(pageA, mentionNote.trim());
        await expect(resultNotice.locator('.reaction-summary [data-reaction-result=get]')).toContainText(names.colleague);
        await expect(resultNotice.locator('[data-reaction-result]')).toHaveCount(1);
        await expect(resultNotice.locator('[data-reaction], [data-reply-open]')).toHaveCount(0);
        await expect(resultNotice).not.toContainText('加油');
        await expect(resultNotice).not.toContainText('OK');
        await pageB.reload();
        await openNotices(pageB);
        await expect(noticeWith(pageB, mentionNote.trim()).locator('.reaction-summary [data-reaction-result=get]')).toContainText(names.colleague);
        await expect(noticeWith(pageB, mentionNote.trim()).locator('[data-reaction]')).toHaveCount(0);
      }],
      ['同事把收到改为加油，原作者实时只看到加油结果且刷新后保留', async () => {
        const item = noticeWith(pageB, mentionNote.trim());
        await item.locator('[data-reply-open]').click();
        await item.locator('.reply-options [data-reaction=cheer]').click();
        await expect(item.locator('.reply-options')).toHaveCount(0);
        await expect(item.locator('.reaction-summary [data-reaction-result=cheer]')).toContainText(names.colleague);
        await expect(item.locator('[data-reaction-result=get], [data-reaction-result=like]')).toHaveCount(0);
        const resultNotice = noticeWith(pageA, mentionNote.trim());
        await expect(resultNotice.locator('.reaction-summary [data-reaction-result=cheer]')).toContainText(names.colleague);
        await expect(resultNotice.locator('[data-reaction-result]')).toHaveCount(1);
        await expect(resultNotice.locator('[data-reaction], [data-reply-open]')).toHaveCount(0);
        await expect(resultNotice).not.toContainText('收到');
        await expect(resultNotice).not.toContainText('OK');
        assert.deepEqual((await get('colleague', `/api/events?event=${commentSeq}`)).items[0].reactions, [{ key: 'cheer', userIds: [ids.colleague] }]);
        await item.locator('[data-reply-open]').click();
        await item.locator('[data-reaction-cancel]').click();
        await expect(item.locator('[data-reaction-result], .reply-options')).toHaveCount(0);
        await expect(noticeWith(pageA, mentionNote.trim())).toHaveCount(0);
        assert.deepEqual((await get('colleague', `/api/events?event=${commentSeq}`)).items[0].reactions, []);
        await item.locator('[data-reply-open]').click();
        await item.locator('.reply-options [data-reaction=cheer]').click();
        await expect(noticeWith(pageA, mentionNote.trim()).locator('.reaction-summary [data-reaction-result=cheer]')).toContainText(names.colleague);
        await pageA.screenshot({ path: path.join(evidence, 'reaction-result-cheer-1366.png'), fullPage: false });
        await pageA.reload();
        await openNotices(pageA);
        await expect(noticeWith(pageA, mentionNote.trim()).locator('.reaction-summary [data-reaction-result=cheer]')).toBeVisible();
        await gotoGoal(pageA, ids.current);
        const ownComment = pageA.locator(`[data-key="ev-${commentSeq}"]`);
        await expect(ownComment.locator('.reaction-summary [data-reaction-result=cheer]')).toContainText(names.colleague);
        await expect(ownComment.locator('[data-reaction-result]')).toHaveCount(1);
        await expect(ownComment.locator('[data-reaction], [data-reply-open]')).toHaveCount(0);
        await pageA.goto(`${server.origin}/#/?month=2026-11`);
        await openNotices(pageA);
      }],
      ['同事在通知内文字回复，原作者收到回复并可跳回原评论', async () => {
        const item = noticeWith(pageB, mentionNote.trim());
        await item.locator('[data-reply-open]').click();
        await item.locator('.reply-options').getByRole('button', { name: '文字回复', exact: true }).click();
        const composer = item.locator('.reply-composer');
        const replyEditor = composer.locator('textarea[aria-label="回复内容"]');
        // 回归验证：回复框内 @ 同事后继续输入后续文字，候选弹窗保持关闭不遮挡按钮
        await replyEditor.fill(`找@${names.owner}`);
        const replyCandidate = pageB.locator(`[role=option][data-user-id="${ids.owner}"]`);
        await expect(replyCandidate).toBeVisible();
        await replyCandidate.click();
        await expect(pageB.locator('[role=listbox]')).toHaveCount(0);
        await replyEditor.press('End');
        await replyEditor.pressSequentially('同步信息');
        await expect(pageB.locator('[role=listbox]')).toHaveCount(0);
        await replyEditor.fill('虚构反馈：已收到样品，明天安排拍摄。');
        await composer.locator('[data-reply-send]').click();
        await expect(noticeWith(pageA, '虚构反馈：已收到样品，明天安排拍摄。')).toBeVisible();
        const reply = (await get('owner', `/api/events?goal=${ids.current}`)).items.find(event => event.data.note === '虚构反馈：已收到样品，明天安排拍摄。');
        assert.equal(reply.data.replyTo, commentSeq);
        const notification = noticeWith(pageA, '虚构反馈：已收到样品，明天安排拍摄。');
        await expect(notification.locator('[data-reaction], .reply-options')).toHaveCount(0);
        await expect(notification.locator('[data-reaction-result]')).toHaveCount(0);
        await expect(notification).not.toContainText('加油');
        await expect(notification).not.toContainText('OK');
        await pageA.screenshot({ path: path.join(evidence, 'reply-result-text-1366.png'), fullPage: false });
        await notification.getByRole('link', { name: /查看原评论/ }).first().click();
        await pageA.waitForSelector('.goal-head');
        await expect(pageA.locator(`[data-key="ev-${commentSeq}"][data-targeted=true]`)).toBeVisible();
        await expect(pageA.locator('#main')).toContainText('虚构反馈：已收到样品，明天安排拍摄。');
      }],
      ['实时更新保留未发送的 @ 草稿、结构化提及和输入焦点', async () => {
        await gotoGoal(pageA, ids.current);
        const editor = pageA.locator('.comment-box textarea[aria-label="评论内容"]');
        await chooseMention(pageA, editor, '草稿 ');
        await editor.press('End');
        await editor.pressSequentially(' 还有一份资料待补充');
        await expect(pageA.locator('[role=listbox]')).toHaveCount(0);
        const draft = await editor.inputValue();
        await editor.focus();
        ok(await call('colleague', 'POST', `/api/goals/${ids.current}/checkins`, { note: '虚构另一会话实时进展' }));
        await expect(pageA.locator('.timeline')).toContainText('虚构另一会话实时进展');
        await expect(editor).toHaveValue(draft);
        assert.equal(await editor.evaluate(element => document.activeElement === element), true, '实时刷新后焦点留在评论框');
      }],
      ['说一句和记一笔弹层可点击候选，中文组词中的回车不会误选', async () => {
        for (const action of ['comment', 'checkin']) {
          await pageA.locator(`.goal-head [data-act=${action}]`).click();
          const dialog = pageA.locator('dialog[open]').last();
          const editor = dialog.locator('.mention-editor textarea[aria-label="评论内容"]');
          await expect(editor).toBeVisible();
          await editor.dispatchEvent('compositionstart');
          await editor.fill(`@${names.colleague}`);
          await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
          assert.equal(await pageA.locator('[role=listbox]').count(), 0, '组词期间不打开候选或替用户确认提及');
          assert.deepEqual(JSON.parse(await dialog.locator('[name=note-mentions]').inputValue()), []);
          await editor.dispatchEvent('compositionend');
          await editor.fill('');
          await dialog.locator('[data-mention-open]').click();
          const candidate = pageA.locator(`[role=option][data-user-id="${ids.colleague}"]`);
          await expect(candidate).toBeVisible();
          assert.equal(await candidate.evaluate(element => element.closest('[popover]')?.matches(':popover-open')), true, '弹层内候选进入浏览器顶层');
          await candidate.click();
          await expect(editor).toHaveValue(new RegExp(`@${names.colleague}`));
          assert.equal(JSON.parse(await dialog.locator('[name=note-mentions]').inputValue())[0].userId, ids.colleague);
          await expect(dialog.locator('.mention-tools')).toContainText(`将提醒：${names.colleague}`);
          await pageA.screenshot({ path: path.join(evidence, `dialog-${action}.png`), fullPage: false });
          await dialog.locator('[data-close]').last().click();
          await expect(pageA.locator('dialog[open]')).toHaveCount(0);
        }
      }],
      ['桌面、平板、手机的通知、反馈与提及候选无横向溢出', async () => {
        const layoutErrors = [];
        const overflowInfo = async page => page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, elements: [...document.querySelectorAll('body *')].map(element => ({ tag: element.tagName, className: element.className?.baseVal ?? element.className, left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right })).filter(element => element.right > innerWidth + 1 && element.right > 0).slice(0, 16) }));
        for (const width of [1366, 768, 390]) {
          await pageB.setViewportSize({ width, height: 900 });
          await pageB.goto(`${server.origin}/#/?month=2026-11`);
          await openNotices(pageB);
          await expect(noticeWith(pageB, mentionNote.trim())).toBeVisible();
          await pageB.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await pageB.screenshot({ path: path.join(evidence, `notifications-${width}.png`), fullPage: false });
          const homeOverflow = await overflowInfo(pageB);
          if (homeOverflow.scrollWidth > width + 1) layoutErrors.push({ page: '工作台', ...homeOverflow });
          await closeNotices(pageB);
          await pageA.setViewportSize({ width, height: 900 });
          await gotoGoal(pageA, ids.current);
          const editor = pageA.locator('.comment-box textarea[aria-label="评论内容"]');
          await editor.fill('');
          await editor.fill(`@${names.colleague}`);
          const candidate = pageA.locator(`[role=option][data-user-id="${ids.colleague}"]`);
          await expect(candidate).toBeVisible();
          let box;
          await expect.poll(async () => { box = await candidate.boundingBox(); return Boolean(box); }, { message: `${width} 像素候选完成布局` }).toBe(true);
          assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `${width} 像素提及候选处于视口内`);
          await pageA.screenshot({ path: path.join(evidence, `mention-editor-${width}.png`), fullPage: false });
          const goalOverflow = await overflowInfo(pageA);
          if (goalOverflow.scrollWidth > width + 1) layoutErrors.push({ page: '详情', ...goalOverflow });
          await editor.press('Escape');
          assert.equal(await pageA.locator('[role=listbox]').count(), 0);
        }
        assert.deepEqual(layoutErrors, [], '页面无横向溢出：' + JSON.stringify(layoutErrors));
        assert.deepEqual(errors, [], '浏览器无脚本异常');
        assert.deepEqual(failedRequests, [], '浏览器无非预期资源失败');
      }],
      ['动态翻页旧评论和个人主页接收远端反馈后即时替换结果', async () => {
        const react = async (seq, reaction) => ok(await call('colleague', 'POST', `/api/events/${seq}/reaction`, { reaction }));
        const onlyResult = async (item, key) => {
          await expect(item.locator(`.reaction-summary [data-reaction-result=${key}]`)).toContainText(names.colleague);
          await expect(item.locator('[data-reaction-result]')).toHaveCount(1);
          await expect(item.locator('[data-reaction], .reply-options')).toHaveCount(0);
          for (const other of ['get', 'like', 'cheer'].filter(value => value !== key)) await expect(item.locator(`[data-reaction-result=${other}]`)).toHaveCount(0);
        };
        await pageA.setViewportSize({ width: 1366, height: 900 });
        await react(commentSeq, 'get');
        await pageA.goto(`${server.origin}/#/pulse?month=2026-11`);
        await pageA.waitForSelector('.page.pulse');
        await onlyResult(pageA.locator(`[data-key="ev-${commentSeq}"]`), 'get');
        for (let index = 1; index <= 31; index++) {
          ok(await call('owner', 'POST', `/api/goals/${ids.current}/checkins`, { note: `虚构动态翻页填充留言-${index}` }));
        }
        await expect(pageA.locator('.feed')).toContainText('虚构动态翻页填充留言-31');
        // 先验证实时合并保留了已加载的原评论，再重新进入以强制通过“更早动态”取回它。
        await onlyResult(pageA.locator(`[data-key="ev-${commentSeq}"]`), 'get');
        await pageA.reload();
        await expect(pageA.locator('.feed')).toContainText('虚构动态翻页填充留言-31');
        await expect(pageA.locator(`[data-key="ev-${commentSeq}"]`)).toHaveCount(0);
        await pageA.locator('[data-act=pulse-more]').click();
        const olderComment = pageA.locator(`[data-key="ev-${commentSeq}"]`);
        await onlyResult(olderComment, 'get');
        for (const reaction of ['like', 'cheer']) {
          await react(commentSeq, reaction);
          await onlyResult(olderComment, reaction);
        }
        await olderComment.screenshot({ path: path.join(evidence, 'pulse-older-comment-feedback-1366.png') });

        const personComment = ok(await call('owner', 'POST', `/api/goals/${ids.current}/checkins`, { note: '虚构个人主页反馈验证留言' })).result.seq;
        await react(personComment, 'get');
        await pageA.goto(`${server.origin}/#/p/${ids.owner}?month=2026-11`);
        await pageA.waitForSelector('.person-page');
        const profileComment = pageA.locator(`[data-key="ev-${personComment}"]`);
        await onlyResult(profileComment, 'get');
        for (const reaction of ['like', 'cheer']) {
          await react(personComment, reaction);
          await onlyResult(profileComment, reaction);
        }
        await profileComment.screenshot({ path: path.join(evidence, 'person-comment-feedback-1366.png') });
        await pageA.locator('[data-act=person-events-more]').click();
        const history = pageA.locator('.person-page [data-event-seq]').filter({ hasText: '虚构动态翻页填充留言-12' });
        await expect(history).toBeVisible();
        const historySeq = Number(await history.getAttribute('data-event-seq'));
        await react(historySeq, 'get');
        await onlyResult(history, 'get');
        ok(await call('owner', 'POST', `/api/goals/${ids.current}/checkins`, { note: '虚构个人主页新增动态' }));
        await expect(pageA.locator('.person-page')).toContainText('虚构个人主页新增动态');
        await onlyResult(history, 'get');
        await pageA.goto(`${server.origin}/#/pulse?month=2026-11`);
        await pageA.waitForSelector('.page.pulse');
        await react(personComment, 'like');
        await pageA.goBack();
        await onlyResult(profileComment, 'like');
        assert.deepEqual((await get('owner', `/api/events?event=${commentSeq}`)).items[0].reactions, [{ key: 'cheer', userIds: [ids.colleague] }], '原评论恢复为加油，便于后续验收');
        assert.deepEqual(errors, [], '跨页面远端反馈无脚本异常');
        assert.deepEqual(failedRequests, [], '跨页面远端反馈无非预期资源失败');
      }],
      [negativeProbe ? '负向探针：仅浏览器去除视图保护后，两次稳定复现冷加载渲染异常' : '冷加载与刷新目标深链时，动态先于懒加载模块返回也无渲染异常', async () => {
        const context = await browser.newContext({
          storageState: await pageA.context().storageState(),
          viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce'
        });
        const cold = await context.newPage();
        const coldErrors = [];
        cold.on('pageerror', error => coldErrors.push(error.message));
        // 可选负向探针只改浏览器收到的构建产物，不改源码或服务器文件。
        // 用于确认移除保护分支时本用例确实复现竞态；普通回归不启用。
        const probeWithoutGuard = negativeProbe;
        if (probeWithoutGuard) {
          await context.route(/\/static\/index-[^/?]+\.js(?:\?.*)?$/, async route => {
            const response = await route.fetch();
            const body = await response.text();
            const guard = /(const ([\w$]+)=[\w$]+\[[\w$]+\.name\];)if\(!\2\)return;(?=const [\w$]+=[\w$]+\("#main"\))/;
            assert.match(body, guard, '负向探针找到目标视图初始化保护分支');
            await route.fulfill({ response, body: body.replace(guard, '$1') });
          });
        }
        let moduleStarted, releaseModule, moduleRequests = 0;
        await context.route(/\/static\/goal-[^/?]+\.js(?:\?.*)?$/, async route => {
          moduleRequests++;
          moduleStarted();
          await new Promise(resolve => { releaseModule = resolve; });
          await route.continue();
        });
        try {
          for (const round of [0, 1]) {
            coldErrors.length = 0;
            const started = new Promise(resolve => { moduleStarted = resolve; });
            const eventsReady = cold.waitForResponse(response => {
              const url = new URL(response.url());
              return url.origin === server.origin && url.pathname === '/api/events' && url.searchParams.get('limit') === '60' && !url.searchParams.has('goal');
            });
            // 不先等待导航结束；目标模块被门闩挂起时，feedSeed 必须仍能完成。
            const navigation = round === 0
              ? cold.goto(`${server.origin}/#/g/${ids.current}/feed?month=2026-11`, { waitUntil: 'domcontentloaded' })
              : cold.reload({ waitUntil: 'domcontentloaded' });
            navigation.catch(() => {});
            try {
              const response = await eventsReady;
              assert.equal(response.status(), 200, '首屏动态接口正常返回');
              await response.finished();
              await started;
              assert.equal(moduleRequests, round + 1, '每次冷加载或刷新均重新拦截懒加载模块，禁用缓存命中');
              await expect(cold.locator('#main')).toHaveCount(1);
              await cold.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
              await expect(cold.locator('.goal-page')).toHaveCount(0);
              if (probeWithoutGuard) {
                assert.ok(coldErrors.some(message => /render/.test(message)), '移除保护后，在目标模块返回之前稳定复现 render 异常');
              } else {
                assert.deepEqual(coldErrors, [], '动态已完成而详情模块仍挂起时无脚本异常');
              }
              coldLoadResults.push({ scenario: round === 0 ? '首次深链' : '刷新深链', feedCompleted: true, goalModulePending: true, errors: [...coldErrors] });
            } finally { releaseModule?.(); }
            await navigation;
            await expect(cold.locator('.goal-head h1')).toHaveText('虚构十一月样品寄送');
            await expect(cold.locator('.comment-box textarea[aria-label="评论内容"]')).toBeVisible();
            await expect(cold.locator('.timeline')).toContainText('虚构个人主页反馈验证留言');
            if (!probeWithoutGuard) assert.deepEqual(coldErrors, [], '完成详情渲染后仍无脚本异常');
          }
        } finally {
          releaseModule?.();
          await context.close();
        }
      }]
    ]);
    fs.writeFileSync(path.join(evidence, negativeProbe ? 'cold-load-negative-probe.json' : 'result.json'), JSON.stringify({ passed, negativeProbe, coldLoadResults, screenshots: [1366, 768, 390], errors, failedRequests, data: '仅专用测试库中的随机隔离空间及虚构数据' }, null, 2) + '\n');
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
