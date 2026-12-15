'use strict';

const assert = require('node:assert/strict');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_DEMO: '1', GUOQI_TODAY: '2026-12-15' } });
  let browser;
  try {
    const errors = [];
    browser = await chromium.launch();
    const openTeam = async id => {
      const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(server.origin);
      await page.locator(`[data-user="${id}"]`).click();
      await page.locator('.nav a[href^="#/team"]').click();
      await expect(page.locator('.page.team')).toBeVisible();
      return page;
    };
    const ownerPost = async (url, body) => ok(await server.rawCall('owner', 'POST', url, body)).result;
    const personas = ok(await server.rawCall('anon', 'GET', '/api/demo/personas')).personas;
    const owner = personas[0].userId;
    const lead = personas[1].userId;
    ok(await server.rawCall('owner', 'POST', '/api/demo/login', { userId: owner }));
    let dept = 2;
    for (const name of ['虚构视频组', '虚构配音线', '虚构剪辑小组']) {
      dept = (await ownerPost('/api/departments', { name, parentId: dept })).id;
    }
    const member = (await ownerPost('/api/users', { name: '虚构程小禾', departmentId: dept, phone: '13900008851' })).id;
    const outside = (await ownerPost('/api/users', { name: '虚构外组同事', phone: '13900008852' })).id;
    const leadData = ok(await server.rawCall('lead', 'POST', '/api/demo/login', { userId: lead })).data;
    const page = await openTeam(lead);
    const select = page.locator('[data-change="team-dept"]');
    const direct = page.locator('[data-act="team-direct"]');
    const reset = page.locator('[data-act="team-reset"]');
    const search = page.getByRole('searchbox', { name: '搜索成员' });
    const employee = id => page.locator(`[data-key="tr-${id}"]`);
    const count = key => page.locator(`[data-filter="${key}"]`).locator('b,small');
    const urlParam = key => new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get(key);

    await run('团队多层协同', [
      ['部门负责人看见五级下属，直属和部门交叉筛选严格遵循服务端范围', async () => {
        assert.ok(leadData.access.teamIds.includes(member));
        assert.ok(!leadData.access.teamIds.includes(outside));
        await expect(employee(outside)).toHaveCount(0);
        await expect(select.locator(`option[value="${dept}"]`)).toContainText('内容业务 / 成片方向 / 虚构视频组 / 虚构配音线 / 虚构剪辑小组');
        await select.selectOption('1');
        await expect(employee(member)).toBeVisible();
        await direct.click();
        await expect(direct).toHaveAttribute('aria-pressed', 'true');
        await expect(count('all')).toHaveText(String(leadData.access.directReportIds.length));
        await expect(employee(member)).toHaveCount(0);
        assert.equal(urlParam('dept'), '1');
        assert.equal(urlParam('direct'), '1');
        await page.reload();
        await expect(select).toHaveValue('1');
        await expect(direct).toHaveAttribute('aria-pressed', 'true');
        await page.goBack();
        await expect(direct).toHaveAttribute('aria-pressed', 'false');
        await expect(employee(member)).toBeVisible();
      }],
      ['按上层部门搜索、空列表恢复和支持目标直达', async () => {
        await reset.click();
        await expect(select).toHaveValue('');
        await search.fill('虚构视频组');
        await expect(count('all')).toHaveText('1');
        await expect(employee(member)).toBeVisible();
        await search.fill('虚构外组同事');
        await expect(page.locator('.soft-empty')).toContainText('没有符合条件');
        await reset.click();
        await expect(search).toHaveValue('');
        await page.locator('[data-filter="help"]').click();
        const link = page.locator('.team-followup').first();
        await expect(link).toBeVisible();
        const name = await link.locator('b').innerText();
        await link.click();
        await expect(page.locator('.goal-head h1')).toHaveText(name);
        assert.equal(urlParam('month'), '2026-12');
        await page.goBack();
        await expect(page.locator('[data-filter="help"]')).toHaveAttribute('aria-pressed', 'true');
        await reset.click();
        await expect(page.locator('[data-filter="all"]')).toHaveAttribute('aria-pressed', 'true');
      }],
      ['按所选月补齐目标，预选正确的负责人，回读后不再列为缺口或都顺利', async () => {
        await select.selectOption(String(dept));
        await expect(count('none')).toHaveText('1');
        await page.locator('[data-filter="none"]').click();
        await expect(page.locator('[data-filter="none"]')).toHaveAttribute('aria-pressed', 'true');
        await page.locator('[data-act="month-shift"][data-offset="1"]').click();
        await expect(page.locator('#goal-month')).toHaveValue('2027-01');
        assert.equal(urlParam('dept'), String(dept));
        await page.getByRole('button', { name: '为虚构程小禾发起目标' }).click();
        const dialog = page.locator('dialog[open]').last();
        await expect(dialog.locator('.person-pill')).toContainText('虚构程小禾');
        await dialog.locator('[name=title]').fill('虚构一月协作计划');
        await dialog.locator('[name=target]').fill('8');
        await dialog.locator('[name=unit]').fill('条');
        await dialog.locator('[data-submit]').click();
        await expect(page.locator('.goal-head h1')).toHaveText('虚构一月协作计划');
        const id = new URL(page.url()).hash.split('?')[0].split('/')[2];
        const { goal } = ok(await server.rawCall('lead', 'GET', '/api/goals/' + id));
        assert.equal(goal.ownerId, member);
        assert.equal(goal.scope, 'personal');
        assert.equal(goal.startDate, '2027-01-01');
        assert.equal(goal.endDate, '2027-01-31');
        await page.goBack();
        await expect(count('none')).toHaveText('0');
        await expect(employee(member)).toHaveCount(0);
        await page.locator('[data-filter="all"]').click();
        await expect(employee(member)).toContainText('未开始');
        await expect(count('ok')).toHaveText('0');
        await expect(page.locator('.lead')).toContainText('1 位同事，所选月份关联 1 个目标');
      }],
      ['五级组织和长路径在桌面、平板、手机上无整页横向溢出', async () => {
        for (const width of [1366, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(employee(member)).toBeVisible();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width} 像素宽度不应有横向溢出`);
        }
        await page.close();
      }],
      ['公司负责人可跟进没有直属上级的在职成员', async () => {
        const ownerPage = await openTeam(owner);
        await ownerPage.getByRole('searchbox', { name: '搜索成员' }).fill('虚构外组同事');
        await expect(ownerPage.locator(`[data-key="tr-${outside}"]`)).toBeVisible();
        await expect(ownerPage.getByRole('button', { name: '为虚构外组同事发起目标' })).toBeVisible();
        await ownerPage.close();
        assert.deepEqual(errors, []);
      }]
    ]);
  } finally {
    await browser?.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
