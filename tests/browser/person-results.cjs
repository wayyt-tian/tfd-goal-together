'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium, expect} = require('@playwright/test');
const {startServer, ok, run} = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({legacyFixtures: false, env: {GUOQI_DUAL: '0', GUOQI_TODAY: '2026-12-15'}});
  const api = async (who, method, url, body) => ok(await server.rawCall(who, method, url, body));
  const password = '虚构跨周期验收密码1215';
  const phones = {owner: '13900007501', lead: '13900007502', member: '13900007503', peer: '13900007504'};
  const errors = [];
  let browser, member, lead, memberPage, leadPage, owned, joined, leadGoal, shareLink;
  async function account(key, name, fields = {}) {
    const phone = phones[key];
    const {id} = (await api('owner', 'POST', '/api/users', {name, phone, ...fields})).result;
    const link = (await api('owner', 'POST', '/api/admin/users/' + id + '/activation', {})).result.path;
    const token = new URLSearchParams(link.split('?')[1]).get('token');
    await api('anon', 'POST', '/api/account/activate', {token, password});
    await api(key, 'POST', '/api/login', {phone, password});
    return id;
  }
  async function login(who, initial = server.origin) {
    const page = await browser.newPage({viewport: {width: 1366, height: 900}, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce'});
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
        async writeText(text) {
          if (window.denyCopy) throw new Error('测试浏览器无法使用剪贴板');
          window.copiedResultsUrl = text;
        }
      }});
    });
    await page.goto(initial);
    await page.locator('[name=phone]').fill(phones[who]);
    await page.locator('[name=password]').fill(password);
    await page.locator('[type=submit]').click();
    await expect(page.locator('.topbar')).toBeVisible();
    return page;
  }
  const create = async fields => (await api('owner', 'POST', '/api/goals', {
    scope: 'personal', kind: 'measure', target: 100, unit: '件', startDate: '2026-11-01', endDate: '2026-12-31', ...fields
  })).result.id;
  const report = page => page.locator('.person-results');
  const entry = page => page.locator('main a').filter({hasText: '跨周期成果'});
  const role = (page, key) => report(page).locator('[data-results-role="' + key + '"]');
  const share = page => report(page).getByRole('button', {name: '复制分享链接'});
  const row = (page, id) => report(page).locator('[data-result-goal="' + id + '"]');
  const address = (id, from, to) => server.origin + '/#/p/' + id + '/results?from=' + from + '&to=' + to;
  function filters(url) {
    const parsed = new URL(url);
    const [route, query] = parsed.hash.split('?');
    const args = new URLSearchParams(query);
    return [parsed.origin, route, args.get('from'), args.get('to'), args.get('role') || 'all'];
  }
  async function expectResults(page, ids, filter = 'all', id = member, from = '2026-11', to = '2026-12') {
    await expect.poll(() => filters(page.url())).toEqual([server.origin, '#/p/' + id + '/results', from, to, filter]);
    await expect(report(page)).toBeVisible();
    await expect(report(page).getByLabel('起始月份')).toHaveValue(from);
    await expect(report(page).getByLabel('结束月份')).toHaveValue(to);
    await expect.poll(() => report(page).locator('[data-result-goal]').evaluateAll(nodes => nodes.map(node => node.dataset.resultGoal).sort())).toEqual([...ids].sort());
    for (const goal of ids) await expect(row(page, goal)).toBeVisible();
  }
  async function openFromProfile(page, id) {
    await page.goto(server.origin + '/#/p/' + id + '?month=2026-12');
    await entry(page).click({timeout: 6000});
    await expect(page.getByRole('heading', {name: /跨周期成果/}).first()).toBeVisible();
    await expect(report(page)).toBeVisible();
  }
  async function setRange(page, from, to) {
    await report(page).getByLabel('起始月份').fill(from);
    await report(page).getByLabel('结束月份').fill(to);
    await report(page).getByRole('button', {name: '查看区间'}).click();
  }
  try {
    await run('跨周期个人成果与分享权限', [
      ['隔离账号登录，从本人主页查看跨月目标、协作结果，排除月外与归档目标', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'))).token;
        await api('owner', 'POST', '/api/setup', {setupToken, name: '虚构公司负责人', phone: phones.owner, password});
        lead = await account('lead', '虚构业务负责人');
        member = await account('member', '虚构小禾', {managerId: lead});
        await account('peer', '虚构外组同事', {role: 'system_admin'});
        owned = await create({title: '虚构冬季跨月素材交付', ownerId: member});
        joined = await create({title: '虚构十一月协作任务', ownerId: 1, memberIds: [member], endDate: '2026-11-30'});
        leadGoal = await create({title: '虚构业务负责人自有目标', ownerId: lead});
        const autumn = await create({title: '虚构秋季已结束目标', ownerId: member, startDate: '2026-09-01', endDate: '2026-10-31'});
        const archived = await create({title: '虚构已归档目标', ownerId: member});
        await api('owner', 'POST', '/api/goals/' + archived + '/archive', {version: 1});
        for (const [id, date, value] of [[owned,'2026-11-16',14], [owned,'2026-12-06',23], [joined,'2026-11-10',9]]) {
          await api('member', 'POST', '/api/goals/' + id + '/checkins', {date, value});
        }
        await api('owner', 'POST', '/api/goals/' + joined + '/checkins', {date: '2026-11-17', value: 23});
        browser = await chromium.launch();
        memberPage = await login('member');
        await openFromProfile(memberPage, member);
        await expect(report(memberPage).getByLabel('起始月份')).toHaveValue('2026-10');
        await expect(report(memberPage).getByLabel('结束月份')).toHaveValue('2026-12');
        await setRange(memberPage, '2026-09', '2026-09');
        await expectResults(memberPage, [autumn], 'all', member, '2026-09', '2026-09');
        await expect(report(memberPage).locator('[data-result-due]')).toContainText('暂无到期');
        await setRange(memberPage, '2026-09', '2026-10');
        await expectResults(memberPage, [autumn], 'all', member, '2026-09', '2026-10');
        await expect(report(memberPage).locator('[data-result-due]')).toContainText('0 / 1');
        await expect(row(memberPage, autumn)).toContainText('到期未达成');
        await setRange(memberPage, '2026-11', '2026-12');
        await expectResults(memberPage, [owned, joined]);
        await expect(row(memberPage, owned)).toContainText('虚构冬季跨月素材交付');
        await expect(row(memberPage, joined)).toContainText('虚构十一月协作任务');
        await expect(row(memberPage, owned)).toContainText(/37\s*(?:件)?\s*\/\s*100/);
        await expect(row(memberPage, owned)).toContainText('37%');
        await expect(row(memberPage, owned)).toContainText(/2\s*笔/);
        await expect(row(memberPage, joined)).toContainText(/32\s*(?:件)?\s*\/\s*100/);
        await expect(row(memberPage, joined)).toContainText(/9\s*件/);
      }],
      ['切换区间、负责和协作，刷新及浏览器前后退保留筛选', async () => {
        await setRange(memberPage, '2026-12', '2026-12');
        await expectResults(memberPage, [owned], 'all', member, '2026-12', '2026-12');
        await expect(row(memberPage, owned)).toContainText('37%');
        await expect(row(memberPage, owned)).toContainText(/23\s*件/);
        await expect(row(memberPage, owned)).toContainText(/1\s*笔/);
        await setRange(memberPage, '2026-11', '2026-12');
        await expectResults(memberPage, [owned, joined]);
        await role(memberPage, 'owned').click();
        await expectResults(memberPage, [owned], 'owned');
        await role(memberPage, 'joined').click();
        await expectResults(memberPage, [joined], 'joined');
        await memberPage.reload();
        await expectResults(memberPage, [joined], 'joined');
        await memberPage.goBack();
        await expectResults(memberPage, [owned], 'owned');
        await memberPage.goForward();
        await expectResults(memberPage, [joined], 'joined');
      }],
      ['复制实际分享地址，拒绝写入剪贴板时仍提供可手动复制的完整链接', async () => {
        await share(memberPage).click();
        await expect.poll(() => memberPage.evaluate(() => window.copiedResultsUrl)).toBeTruthy();
        shareLink = await memberPage.evaluate(() => window.copiedResultsUrl);
        assert.deepEqual(filters(shareLink), filters(memberPage.url()));
        const link = new URL(shareLink);
        assert.equal(link.search, '');
        assert.deepEqual([...new URLSearchParams(link.hash.split('?')[1]).keys()].sort(), ['from', 'role', 'to']);
        assert.equal(link.pathname, '/');
        assert.ok(!/token|session|csrf|password|虚构|139000075/.test(decodeURIComponent(shareLink)));
        await memberPage.evaluate(() => { window.denyCopy = true; });
        await share(memberPage).click();
        const manual = memberPage.getByLabel('分享链接', {exact: true});
        await expect(manual).toBeVisible();
        await expect(manual).toHaveValue(shareLink);
        assert.ok(await manual.evaluate(el => el.readOnly));
      }],
      ['直属上级从分享地址登录查看下属，也能从本人主页查看自己的独立成果', async () => {
        leadPage = await login('lead', shareLink);
        await expectResults(leadPage, [joined], 'joined');
        await role(leadPage, 'all').click();
        await expectResults(leadPage, [owned, joined]);
        await openFromProfile(leadPage, lead);
        await setRange(leadPage, '2026-11', '2026-12');
        await expectResults(leadPage, [leadGoal], 'all', lead);
        await openFromProfile(leadPage, member);
        await setRange(leadPage, '2026-11', '2026-12');
        await expectResults(leadPage, [owned, joined]);
      }],
      ['公司负责人跨团队查看，桌面、平板与手机页面无横向溢出', async () => {
        const page = await login('owner');
        await openFromProfile(page, member);
        await setRange(page, '2026-11', '2026-12');
        await expectResults(page, [owned, joined]);
        for (const width of [1366, 768, 390, 320]) {
          await page.setViewportSize({width, height: 844});
          await expect(row(page, owned)).toBeVisible();
          await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('html,main,.person-results')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className || node.tagName))).toEqual([]);
        }
        await role(page, 'owned').click();
        await expectResults(page, [owned], 'owned');
        await page.close();
      }],
      ['无团队权限的系统管理员没有入口，打开分享链接与未知成员链接均无法查看成果', async () => {
        const outsider = await login('peer');
        await outsider.goto(server.origin + '/#/p/' + member);
        await expect(outsider.locator('.person-head')).toBeVisible();
        await expect(entry(outsider)).toHaveCount(0);
        for (const [id, link] of [[member, shareLink], [98765432, address(98765432, '2026-11', '2026-12')]]) {
          const reply = await server.rawCall('peer', 'GET', '/api/people/' + id + '/results?from=2026-11&to=2026-12');
          assert.ok([403, 404].includes(reply.status), reply.text);
          assert.ok(!reply.text.includes(owned) && !reply.text.includes(joined));
          await outsider.goto(link);
          await expect(outsider.locator('main')).toContainText('无法查看跨周期成果');
          await expect(outsider.locator('[data-result-goal]')).toHaveCount(0);
          await expect(outsider.locator('main')).not.toContainText('虚构十一月协作任务');
          await expect(outsider.locator('main')).not.toContainText('虚构冬季跨月素材交付');
        }
        assert.deepEqual(errors, []);
        assert.equal(server.serverErrors(), '');
      }],
      ['主管核对分月进展时，协作更新自动到达，撤销管理关系后收回已打开页面', async () => {
        const goal = row(leadPage, owned);
        await goal.getByRole('button', {name: /展开.*逐月明细/}).click();
        await expect(goal.locator('.result-facts a')).toHaveCount(2);
        await api('member', 'POST', '/api/goals/' + owned + '/checkins', {date:'2026-12-10', value:4});
        await expect(goal).toContainText(/41\s*\/\s*100/);
        await expect(goal.locator('.result-facts a').last()).toContainText('+27 件');
        const {version} = await server.database.one('SELECT version FROM users WHERE id=?', member);
        await api('owner', 'PUT', '/api/users/' + member, {version,managerId:null});
        await expect(report(leadPage)).toContainText('无法查看跨周期成果');
        await expect(share(leadPage)).toHaveCount(0);
        await expect(report(leadPage).locator('[data-result-goal]')).toHaveCount(0);
        assert.deepEqual(errors, []);
      }]
    ]);
  } finally {
    await browser?.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
