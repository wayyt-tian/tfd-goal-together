'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ env: { GUOQI_DEMO: '1', GUOQI_TODAY: '2026-11-25' } });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce'
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const dialog = () => page.locator('dialog[open]').last();
  const assertNoOverflow = async label => {
    for (const [w, h] of [[1366, 900], [768, 1024], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(80);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, `${label} 在 ${w}px 视口出现横向溢出`);
      if (label === '调整所属路径弹层') { const dir=path.resolve('test-results/goal-move'); fs.mkdirSync(dir,{recursive:true}); await dialog().screenshot({path:path.join(dir,`move-picker-${w}.png`)}); }
    }
    await page.setViewportSize({ width: 1366, height: 900 });
  };

  try {
    await run('工作台升级改造浏览器端到端验收', [
      ['新同事登录：3分钟三层对齐引导、右上角消息中心与三端零溢出', async () => {
        await page.goto(server.origin);
        await page.locator('[data-user]').filter({ hasText: '新同事' }).first().click();
        await page.waitForSelector('.page.home');
        assert.equal(await page.locator('.hero-ip').count(), 0);
        assert.equal(await page.locator('.page.home .assistant').count(), 0);
        assert.equal(await page.locator('.page.home .notifications').count(), 0, '我的主画布不再常驻消息流卡片');
        assert.equal(await page.locator('.topbar [data-notif-toggle]').count(), 1, '顶栏右上角常驻消息中心入口');
        assert.equal(await page.locator('.onboard').count(), 1);
        const onboardText = await page.locator('.onboard').innerText();
        assert.match(onboardText, /公司当期北极星/);
        assert.match(onboardText, /核心战役/);
        assert.match(onboardText, /你的首个行动/);
        await assertNoOverflow('新同事首页');
      }],

      ['一线成员：首屏直达目标卡片、行内极速记进展、阻碍置顶与隐私边界校验', async () => {
        await page.locator('.me-menu summary').click();
        await page.locator('.me-menu [data-act=switch-persona]').click();
        await page.waitForSelector('[data-user]');
        await page.locator('[data-user]').filter({ hasText: '一线成员' }).first().click();
        await page.waitForSelector('.page.home');

        // 1366×900 首屏无冗长刷屏，核心负责目标卡片直接出现在上半屏（y < 420px）
        const ownedBox = await page.locator('#owned .gcard').first().boundingBox();
        assert.ok(ownedBox && ownedBox.y < 420, `一线成员首屏核心负责目标应位于上半屏，实际 y=${ownedBox?.y}`);

        const targetCard = page.locator('.gcard:not(.tone-done)').filter({ hasText: '每周两场直播复盘' }).first();
        await targetCard.locator('[data-act=inline-checkin]').click();
        await page.waitForSelector('[data-inline-checkin]');
        const inlineForm = targetCard.locator('[data-inline-checkin]');
        await inlineForm.locator('[name=inlineValue]').fill('0.2');
        await inlineForm.locator('[data-inline-conf=low]').click();
        await inlineForm.locator('[name=inlineBlocker]').fill('样品寄送延迟两天，需供应链协同');
        await inlineForm.locator('[data-inline-submit]').click();
        await page.waitForFunction(() => !document.querySelector('[data-inline-checkin]'));
        await page.waitForSelector('.blocker-banner');
        assert.match(await page.locator('.blocker-banner').innerText(), /样品寄送延迟两天/);

        // 本人周期成果快照三问自评保存
        await page.locator('.hero-snap-link').click();
        await page.waitForSelector('[data-impact-snapshot]');
        await page.locator('[name=selfBreakthrough]').fill('完成核心品类短视频测款突破');
        await page.locator('[data-save-self-review]').click();
        await page.waitForTimeout(300);
        assert.equal(await page.locator('[name=selfBreakthrough]').inputValue(), '完成核心品类短视频测款突破');
        await assertNoOverflow('周期成果快照页');

        // 访问公司负责人（id=1）的周期成果快照应显示受控隐私提示而非数据
        await page.goto(server.origin + '/#/p/1/review');
        await page.waitForSelector('.person-page');
        assert.equal(await page.locator('[data-impact-snapshot]').count(), 0);
        assert.match(await page.locator('.person-page').innerText(), /仅本人、汇报线上级、所辖部门负责人和公司负责人可见/);
      }],

      ['公司负责人：首屏专注目标与阻塞、右上角消息角标、极简重点关注看板与在途移交', async () => {
        await page.locator('.me-menu summary').click();
        await page.locator('.me-menu [data-act=switch-persona]').click();
        await page.waitForSelector('[data-user]');
        await page.locator('[data-user]').filter({ hasText: '公司负责人' }).first().click();
        await page.waitForSelector('.page.home');

        // 即使存在阻塞置顶条与新求助消息，首页仍不嵌入大段消息流，核心负责目标直接落在上半屏
        assert.equal(await page.locator('.page.home .notifications').count(), 0);
        const ceoOwnedBox = await page.locator('#owned .gcard').first().boundingBox();
        assert.ok(ceoOwnedBox && ceoOwnedBox.y < 500, `负责人首屏即使有阻塞条也应直接露出核心负责目标卡片，实际 y=${ceoOwnedBox?.y}`);

        // 右上角消息中心角标提示并可展开收起
        await page.locator('[data-notif-toggle]').click();
        await page.waitForSelector('.notifications.notif-panel');
        await assertNoOverflow('右上角消息中心展开态');
        await page.locator('.notif-close').click();
        assert.equal(await page.locator('.notifications.notif-panel').count(), 0);

        // 新建子目标时展示直观大白话“计入上级总额”与“支撑指标（不累加进上级）”，不再出现晦涩“作为先导驱动”
        await page.locator('.new-btn').click();
        await page.waitForSelector('dialog[open]');
        await dialog().locator('[data-pick-parent]').click();
        await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length >= 2);
        await dialog().locator('[data-goal]').first().click();
        await page.waitForTimeout(240);
        const alignBoxText = await dialog().locator('.align-mode-box').innerText();
        assert.match(alignBoxText, /进度怎么和上级目标算/);
        assert.match(alignBoxText, /计入上级总额/);
        assert.match(alignBoxText, /支撑指标（不累加进上级）/);
        assert.doesNotMatch(alignBoxText, /先导驱动/);
        await dialog().locator('[data-close]').first().click();
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));

        // 目标地图护栏展示 + 极简“重点关注”看板（无长句套话、无卡通小助手图）
        await page.goto(server.origin + '/#/map');
        await page.waitForSelector('.page.map');
        assert.equal(await page.locator('.assistant > img').count(), 0);
        const insightText = await page.locator('.assistant').innerText();
        assert.match(insightText, /重点关注/);
        assert.doesNotMatch(insightText, /你能看到的|消除盲区|实时汇总/);
        assert.match(await page.locator('.page.map').innerText(), /护栏：/);
        await assertNoOverflow('目标地图页');

        // 动态页“与我及阻塞”筛选
        await page.goto(server.origin + '/#/pulse');
        await page.waitForSelector('.page.pulse');
        assert.equal(await page.locator('.assistant > img').count(), 0);
        await page.locator('[data-act=pulse-filter][data-filter=focus]').click();
        await page.waitForTimeout(250);
        await assertNoOverflow('动态聚焦页');

        // 查看下属周期成果快照并填写上级校准
        const personas = ok(await server.rawCall('__p', 'GET', '/api/demo/personas')).personas;
        const memberPersona = personas.find(p => p.label === '一线成员');
        await page.goto(`${server.origin}/#/p/${memberPersona.userId}/review`);
        await page.waitForSelector('[data-impact-snapshot]');
        assert.match(await page.locator('[data-impact-snapshot]').innerText(), /完成核心品类短视频测款突破/);
        await page.locator('[data-tier=exceeds]').click();
        await page.locator('[name=reviewerComment]').fill('目标执行节奏稳健，主动暴露卡点协同高效。');
        await page.locator('[data-save-calibration]').click();
        await page.waitForTimeout(300);

        // 在途目标批量移交向导（搜索定位一线成员并移交在途目标）
        await page.goto(server.origin + '/#/admin/members');
        await page.waitForSelector('[data-input=admin-search]');
        await page.locator('[data-input=admin-search]').fill('孔令仪');
        await page.waitForSelector(`[data-act=edit-user][data-id="${memberPersona.userId}"]`);
        await page.locator(`[data-act=edit-user][data-id="${memberPersona.userId}"]`).click();
        await page.waitForSelector('dialog[open]');
        await dialog().locator('[data-handover]').click();
        await page.waitForSelector('[data-handover-goals]');
        assert.ok(await dialog().locator('[data-goal-check]').count() >= 1);
        await dialog().locator('[data-pick-to]').click();
        await dialog().locator('[data-q]').fill('周以宁');
        await dialog().locator('[data-person]').first().click();
        await page.waitForTimeout(250);
        await dialog().locator('[data-handover-submit]').click();
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));

        // 目标拆解路径调整：将顶层误挂的「858、9923完成素材基建」一键归入同层子目标下
        await page.goto(server.origin + '/#/map');
        await page.waitForSelector('.star a.cover');
        await page.locator('.star a.cover').first().click();
        await page.waitForSelector('.page.goal-page .rows .crow');
        await assertNoOverflow('目标详情拆解路径移路径入口');

        // 在当前顶层目标下新建一项关键动作「858、9923完成素材基建」
        await page.locator('.split-menu > summary').click();
        await page.locator('.split-menu [data-act=new-goal]').click();
        await page.waitForSelector('dialog[open]');
        await dialog().locator('[data-kind=action]').click();
        await dialog().locator('[name=title]').fill('858、9923完成素材基建');
        await dialog().locator('[data-submit]').click();
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));
        await page.waitForSelector('.crow:has-text("858、9923完成素材基建")');

        // 点击该行的「移路径」，通过「快捷调整（同层归入）」直接移入第一个同层子目标下
        const siblingRow = page.locator('.crow').filter({ hasNotText: '858、9923完成素材基建' }).first();
        const siblingTitle = (await siblingRow.locator('.crow-title b').innerText()).trim();
        const misplacedRow = page.locator('.crow').filter({ hasText: '858、9923完成素材基建' }).first();
        await misplacedRow.locator('[data-act=move-goal]').click();
        await page.waitForSelector('dialog[open] [data-move-quick]');
        await assertNoOverflow('调整所属路径弹层');

        await dialog().locator('[data-move-quick] [data-move-parent]').filter({ hasText: siblingTitle }).first().click();
        await page.waitForSelector('dialog[open] [data-move-preview]');
        assert.match(await dialog().locator('[data-move-preview]').innerText(), new RegExp(siblingTitle));
        await dialog().locator('[data-submit]').click();
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));

        // 原顶层「下一层」列表已移除该项，进入同层目标后可在其「拆解路径」下看到该项
        await page.waitForFunction(() => ![...document.querySelectorAll('.crow .crow-title b')].some(el => el.textContent.includes('858、9923完成素材基建')));
        await page.locator('.crow').filter({ hasText: siblingTitle }).first().locator('a.cover').click();
        await page.waitForSelector('.crow:has-text("858、9923完成素材基建")');
        await assertNoOverflow('归入同层目标后的下级详情页');

        assert.deepEqual(errors, []);
      }]
    ]);
  } finally {
    await browser.close();
    await server.stop();
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
