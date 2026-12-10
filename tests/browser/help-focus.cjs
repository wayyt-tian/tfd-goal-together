'use strict';
// 随机测试隔离空间、真实登录协议；只使用虚构账号。
// 从项目根目录运行：npm run build && node tests/browser/help-focus.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_DUAL: '0', GUOQI_TODAY: '2026-11-26' } });
  const evidence = path.resolve(__dirname, '../../test-results/help-focus');
  const password = '虚构帮助焦点测试密码1234';
  const phone = '13900009701';
  const errors = [], checks = [];
  let browser, page;
  async function openWithKeyboard() {
    const menu = page.locator('.me-menu');
    const trigger = menu.locator(':scope > summary');
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(menu).toHaveJSProperty('open', true);
    const help = menu.locator('[data-act=help]');
    await help.focus(); await help.press('Enter');
    await expect(page.locator('dialog[open]')).toBeVisible();
    await expect(page.locator('dialog[open] h2')).toHaveText('三句话学会用');
    await expect(menu).toHaveJSProperty('open', false);
    assert.equal(await page.evaluate(() => document.querySelector('dialog[open]').contains(document.activeElement)), true, '帮助打开后焦点位于弹层内');
  }
  async function checkClose(method) {
    for (const width of [1366, 768, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await openWithKeyboard();
      const dialog = page.locator('dialog[open]');
      if (method === 'escape') await page.keyboard.press('Escape');
      else if (method === 'close-button') await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      else await dialog.getByRole('button', { name: '知道了', exact: true }).click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      const trigger = page.locator('.me-menu > summary');
      await expect(trigger).toBeVisible();
      await expect(trigger).toBeFocused();
      await expect(page.locator('.me-menu')).toHaveJSProperty('open', false);
      // 证明键盘用户可以从恢复点继续操作，而非只检查一个样式或内部状态。
      await page.keyboard.press('Enter');
      await expect(page.locator('.me-menu')).toHaveJSProperty('open', true);
      await page.keyboard.press('Escape');
      await expect(page.locator('.me-menu')).toHaveJSProperty('open', false);
      await expect(trigger).toBeFocused();
      checks.push({ width, closeMethod: method, focusReturnedTo: '.me-menu > summary', continuedWithKeyboard: true });
      if (method === 'escape') await page.screenshot({ path: path.join(evidence, `help-closed-focused-${width}.png`), animations: 'disabled' });
    }
  }
  try {
    fs.mkdirSync(evidence, { recursive: true });
    const passed = await run('帮助关闭后的键盘焦点', [
      ['真实协议创建虚构账号并登录，菜单可用键盘打开帮助', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'), 'utf8')).token;
        ok(await server.rawCall('owner', 'POST', '/api/setup', { name: '虚构帮助体验员', phone, password, setupToken }));
        browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
        const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN', reducedMotion: 'reduce' });
        page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
        await page.goto(server.origin);
        await page.locator('[name=phone]').fill(phone); await page.locator('[name=password]').fill(password);
        await page.locator('[type=submit]').click(); await expect(page.locator('.page.home')).toBeVisible();
      }],
      ['Esc 关闭后在三个宽度恢复到可见头像入口，并可继续按键操作', async () => { await checkClose('escape'); }],
      ['关闭按钮关闭后在三个宽度恢复到可见头像入口', async () => { await checkClose('close-button'); }],
      ['知道了关闭后在三个宽度恢复焦点，且没有脚本异常', async () => { await checkClose('understood'); assert.deepEqual(errors, []); }]
    ]);
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ passed, checks, errors, data: '仅本地专用测试库随机隔离空间与虚构账号' }, null, 2) + '\n');
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
