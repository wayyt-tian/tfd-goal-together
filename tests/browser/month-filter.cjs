'use strict';
// 使用独立测试库和虚构数据，验证目标月份在列表、摘要和活动页面之间一致。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ env: { GUOQI_DEMO: '1', GUOQI_TODAY: '2026-11-25' } });
  let browser;
  const ids = {};
  const titles = {};
  let member;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const monthInput = () => page.getByRole('textbox', { name: '目标月份' }).or(page.locator('input[aria-label="目标月份"]')).first();
    const star = key => page.locator(`[data-key="ns-${ids[key]}"]`);
    const card = key => page.locator(`[data-key="gc-${ids[key]}"]`);
    const monthReady = async month => {
      await page.waitForFunction(value => document.querySelector('input[aria-label="目标月份"]')?.value === value && new URLSearchParams(location.hash.split('?')[1]).get('month') === value, month);
    };
    const chooseMonth = async month => {
      await monthInput().fill(month);
      await monthInput().dispatchEvent('change');
      await monthReady(month);
    };
    const go = async (route, month) => {
      await page.goto(`${server.origin}/#${route}?month=${month}`);
      await monthReady(month);
    };
    const expandHome = async () => {
      for (const button of await page.locator('[data-act="toggle-list"]').all()) {
        if ((await button.textContent()).includes('展开')) await button.click();
      }
    };
    async function addGoal(key, startDate, endDate, extra = {}) {
      titles[key] = `虚构月筛目标-${key}`;
      ids[key] = ok(await server.call('owner', 'POST', '/api/goals', {
        scope: 'company', kind: 'measure', title: titles[key], target: 100, unit: '个', startDate, endDate, ...extra
      })).result.id;
    }
    async function record(key, date, value = 1) {
      const body = { note: `虚构月筛进展-${key}`, date };
      if (value !== null) body.value = value;
      ok(await server.call('owner', 'POST', `/api/goals/${ids[key]}/checkins`, body));
    }

    await run('目标月份浏览器交互', [
      ['准备多月、跨年、闰年和父子周期不同的虚构目标', async () => {
        const login = ok(await server.call('owner', 'POST', '/api/demo/login', { userId: 1 }));
        member = login.data.people.find(person => person.id !== 1 && person.active);
        assert.ok(member);
        await addGoal('十月', '2026-10-01', '2026-10-31');
        await addGoal('十一月', '2026-11-01', '2026-11-30');
        await addGoal('十二月', '2026-12-01', '2026-12-31');
        await addGoal('跨月', '2026-10-20', '2026-11-10');
        await addGoal('跨年', '2026-12-20', '2027-01-10');
        await addGoal('闰日', '2024-02-29', '2024-03-01');
        await addGoal('路径上层', '2026-10-01', '2026-10-31');
        await addGoal('月内子项', '2026-11-01', '2026-11-30', { parentId: ids.路径上层, ownerId: member.id, memberIds: [1] });
        await addGoal('月外子项', '2026-10-01', '2026-10-31', { parentId: ids.路径上层, ownerId: member.id, memberIds: [1] });
        await record('十月', '2026-10-25');
        await record('十一月', '2026-11-25');
        // 留言发生在十一月，仍属于十二月目标，不能拿事件日期当目标周期。
        await record('十二月', '2026-11-25', null);
        await record('月内子项', '2026-11-25');
      }],
      ['默认当月，目标地图只展示本月目标并保留必要路径', async () => {
        await page.goto(server.origin);
        await page.locator('[data-user="1"]').click();
        await page.waitForSelector('.page.home');
        await monthReady('2026-11');
        await page.locator('.nav a[href^="#/map"]').click();
        await page.waitForSelector('.page.map');
        await expect(star('十一月')).toBeVisible();
        await expect(star('跨月')).toBeVisible();
        await expect(star('十月')).toHaveCount(0);
        await expect(star('十二月')).toHaveCount(0);
        await expect(star('跨年')).toHaveCount(0);
        await expect(star('闰日')).toHaveCount(0);
        await expect(star('路径上层')).toContainText('路径上下文');
        await expect(page.locator('[data-act="month-current"]')).toBeDisabled();
      }],
      ['我的、团队和个人主页的目标与统计使用同一月份', async () => {
        await page.locator('.nav a[href^="#/"]').filter({ hasText: '我的' }).click();
        await page.waitForSelector('.page.home');
        await monthReady('2026-11');
        await expandHome();
        await expect(card('十一月')).toBeVisible();
        await expect(card('十月')).toHaveCount(0);
        await expect(card('十二月')).toHaveCount(0);
        await page.locator('.nav a[href^="#/team"]').click();
        await page.waitForSelector('.page.team');
        await monthReady('2026-11');
        const dots = await page.locator('.team-row .dots i[title]').evaluateAll(elements => elements.map(element => element.title).join('\n'));
        assert.ok(dots.includes(titles.月内子项), '团队摘要包含月内目标');
        assert.ok(!dots.includes(titles.月外子项), '团队摘要排除月外目标');
        await go(`/p/${member.id}`, '2026-11');
        await page.waitForSelector('.person-page');
        await expect(card('月内子项')).toBeVisible();
        await expect(card('月外子项')).toHaveCount(0);
        await chooseMonth('2026-10');
        await expect(card('月外子项')).toBeVisible();
        await expect(card('月内子项')).toHaveCount(0);
      }],
      ['动态与进展记录按目标周期过滤，未来目标留言不会混入当月', async () => {
        await go('/pulse', '2026-11');
        await expect(page.locator('.feed')).toContainText(titles.十一月);
        await expect(page.locator('.feed')).not.toContainText(titles.十月);
        await expect(page.locator('.feed')).not.toContainText(titles.十二月);
        await chooseMonth('2026-12');
        await expect(page.locator('.feed')).toContainText('虚构月筛进展-十二月');
        await expect(page.locator('.feed')).not.toContainText('虚构月筛进展-十一月');
        await go('/me/records', '2026-11');
        await expect(page.locator('.record-list')).toContainText('虚构月筛进展-十一月');
        await expect(page.locator('.record-list')).not.toContainText('虚构月筛进展-十月');
        await expect(page.locator('.record-list')).not.toContainText('虚构月筛进展-十二月');
        await chooseMonth('2026-10');
        await expect(page.locator('.record-list')).toContainText('虚构月筛进展-十月');
        await expect(page.locator('.record-list')).not.toContainText('虚构月筛进展-十一月');
      }],
      ['切月跨页保持，刷新及浏览器前进后退保留所选月份', async () => {
        await go('/map', '2026-11');
        await chooseMonth('2026-10');
        await expect(star('十月')).toBeVisible();
        await expect(star('跨月')).toBeVisible();
        await expect(star('十一月')).toHaveCount(0);
        await chooseMonth('2026-12');
        await expect(star('十二月')).toBeVisible();
        await expect(star('跨年')).toBeVisible();
        await page.goBack();
        await monthReady('2026-10');
        await expect(star('十月')).toBeVisible();
        await page.goForward();
        await monthReady('2026-12');
        await expect(star('十二月')).toBeVisible();
        await page.reload();
        await monthReady('2026-12');
        await expect(star('十二月')).toBeVisible();
        await page.locator('.nav a[href^="#/team"]').click();
        await page.waitForSelector('.page.team');
        await monthReady('2026-12');
        await page.locator('.nav a[href^="#/map"]').click();
        await expect(star('十二月')).toBeVisible();
        await monthReady('2026-12');
        await page.locator('[data-act="month-shift"][data-offset="1"]').click();
        await monthReady('2027-01');
        await expect(star('跨年')).toBeVisible();
        await expect(star('十二月')).toHaveCount(0);
        await page.locator('[data-act="month-shift"][data-offset="-1"]').click();
        await monthReady('2026-12');
        await page.locator('[data-act="month-current"]').click();
        await monthReady('2026-11');
      }],
      ['详情筛掉月外子项，切月返回地图；历史月新建默认该月日期', async () => {
        await go('/map', '2026-11');
        await star('路径上层').locator('a.cover').click();
        await page.waitForSelector('.goal-head');
        await expect(page.locator(`[data-key="cr-${ids.月内子项}"]`)).toBeVisible();
        await expect(page.locator(`[data-key="cr-${ids.月外子项}"]`)).toHaveCount(0);
        await chooseMonth('2026-10');
        await page.waitForSelector('.page.map');
        assert.ok(new URL(page.url()).hash.startsWith('#/map?'));
        await page.locator('.new-btn').click();
        const dialog = page.locator('dialog[open]').last();
        await dialog.locator('[data-where="company"]').click();
        await dialog.locator('details.more summary').click();
        assert.equal(await dialog.locator('[name="startDate"]').inputValue(), '2026-10-01');
        assert.equal(await dialog.locator('[name="endDate"]').inputValue(), '2026-10-31');
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog[open]')).toHaveCount(0);
      }],
      ['闰日、跨月边界和空月份均可正常查看', async () => {
        await go('/map', '2024-02');
        await expect(star('闰日')).toBeVisible();
        await chooseMonth('2024-03');
        await expect(star('闰日')).toBeVisible();
        await chooseMonth('2035-04');
        await expect(page.locator('.star:not(.add)')).toHaveCount(0);
        await expect(page.locator('#main')).toContainText('所选月份');
        await page.locator('.nav a[href^="#/team"]').click();
        await page.waitForSelector('.page.team');
        await monthReady('2035-04');
        assert.equal(await page.locator('.team-row .dots i').count(), 0);
        await page.locator('.nav a[href^="#/"]').filter({ hasText: '我的' }).click();
        await page.waitForSelector('.page.home');
        await expect(page.locator('.gcard')).toHaveCount(0);
        await expect(page.locator('#main')).toContainText('所选月份');
      }],
      ['桌面、平板和手机月份控件完整可用且无控件溢出', async () => {
        await go('/map', '2026-11');
        fs.mkdirSync(path.join(__dirname, '../../test-results'), { recursive: true });
        for (const width of [1366, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          // 视口尺寸先更新，媒体查询样式要到下一帧才完成布局。
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const filter = page.locator('.month-filter');
          await expect(filter).toBeVisible();
          assert.equal(await filter.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, `${width}像素月份筛选器不产生内部横向溢出`);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${width}像素整页不产生横向溢出`);
          for (const element of await filter.locator('input, button').all()) {
            const box = await element.boundingBox();
            assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `${width}像素月份控件在屏幕内`);
          }
          await chooseMonth('2026-10');
          await expect(star('十月')).toBeVisible();
          await page.screenshot({ path: path.join(__dirname, `../../test-results/month-filter-${width}.png`), fullPage: false });
          await page.locator('[data-act="month-current"]').click();
          await monthReady('2026-11');
        }
        assert.deepEqual(errors, []);
      }],
      ['其他会话调整目标周期后，当前详情实时移除月外路径及旧动态', async () => {
        await page.setViewportSize({ width: 1366, height: 900 });
        await addGoal('实时上层', '2026-11-01', '2026-11-30');
        await addGoal('实时子项', '2026-11-01', '2026-11-30', { parentId: ids.实时上层 });
        await record('实时子项', '2026-11-25', null);
        await go(`/g/${ids.实时上层}/feed`, '2026-11');
        await expect(page.locator('#main .timeline')).toContainText('虚构月筛进展-实时子项');
        // API 会话独立于页面登录会话，通过正常事件广播触发页面增量同步。
        ok(await server.call('editor', 'POST', '/api/demo/login', { userId: 1 }));
        const detail = ok(await server.call('editor', 'GET', `/api/goals/${ids.实时子项}`));
        ok(await server.call('editor', 'PATCH', `/api/goals/${ids.实时子项}`, {
          version: detail.goal.version, startDate: '2026-12-01', endDate: '2026-12-31'
        }));
        await expect(page.locator('#main')).not.toContainText('虚构月筛进展-实时子项');
        await monthReady('2026-11');
        await go(`/g/${ids.实时上层}/path`, '2026-11');
        await page.waitForSelector('.goal-head');
        await expect(page.locator(`[data-key="cr-${ids.实时子项}"]`)).toHaveCount(0);
        await go(`/g/${ids.实时上层}/path`, '2026-12');
        await expect(page.locator(`[data-key="cr-${ids.实时子项}"]`)).toBeVisible();
        await go(`/g/${ids.实时上层}/feed`, '2026-12');
        await expect(page.locator('#main .timeline')).toContainText('虚构月筛进展-实时子项');
        assert.deepEqual(errors, []);
      }]
    ]);
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
