'use strict';
// 暂停增量响应后集中放行，验证跨越一页的新动态与已展开历史都能保留。
const assert = require('node:assert/strict');
const { chromium, expect } = require('@playwright/test');
const { startServer, ok, run } = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({ env: { GUOQI_DEMO: '1', GUOQI_TODAY: '2026-11-26' } });
  let browser, context, pulse, detail, goal;
  let hold = false, releaseDelta;
  const gate = new Promise(resolve => { releaseDelta = resolve; });
  const errors = [], fresh = [], old = [];
  const record = async (prefix, list) => {
    for (let index = 0; index < 45; index++) {
      const result = ok(await server.call('owner', 'POST', `/api/goals/${goal}/checkins`, {
        id: `realtime-${prefix}-${String(index).padStart(3, '0')}`, note: `虚构${prefix}动态第${index}条`
      })).result;
      list.push(result.seq);
    }
  };
  try {
    await run('实时动态连续分页', [
      ['准备45条历史动态并打开动态页和目标详情', async () => {
        ok(await server.call('owner', 'POST', '/api/demo/login', { userId: 1 }));
        goal = ok(await server.call('owner', 'POST', '/api/goals', {
          scope: 'personal', kind: 'action', title: '虚构实时分页目标', startDate: '2026-11-01', endDate: '2026-11-30'
        })).result.id;
        await record('历史', old);
        browser = await chromium.launch();
        context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Shanghai' });
        await context.route(/\/api\/delta\?/, async route => { if (hold) await gate; await route.continue(); });
        pulse = await context.newPage();
        pulse.on('pageerror', error => errors.push(error.message));
        await pulse.goto(server.origin);
        await pulse.locator('[data-user="1"]').click();
        await pulse.waitForSelector('.page.home');
        await pulse.goto(`${server.origin}/#/pulse?month=2026-11`);
        await expect(pulse.locator(`[data-event-seq="${old.at(-1)}"]`)).toBeVisible();
        await pulse.locator('[data-act="pulse-more"]').click();
        await expect(pulse.locator(`[data-event-seq="${old[0]}"]`)).toHaveCount(1);
        detail = await context.newPage();
        detail.on('pageerror', error => errors.push(error.message));
        await detail.goto(`${server.origin}/#/g/${goal}/feed?month=2026-11`);
        await expect(detail.locator(`[data-event-seq="${old.at(-1)}"]`)).toBeVisible();
        await detail.locator('[data-act="more-events"]').click();
        await expect(detail.locator(`[data-event-seq="${old[5]}"]`)).toHaveCount(1);
      }],
      ['一次同步45条新评论，两个页面均不跳过中间记录', async () => {
        hold = true;
        await record('新增', fresh);
        hold = false;
        releaseDelta();
        for (const page of [pulse, detail]) {
          await expect.poll(async () => {
            const seqs = await page.locator('[data-event-seq]').evaluateAll(rows => rows.map(row => Number(row.dataset.eventSeq)));
            return fresh.filter(seq => seqs.includes(seq)).length;
          }, { timeout: 20000 }).toBe(45);
          const seqs = await page.locator('[data-event-seq]').evaluateAll(rows => rows.map(row => Number(row.dataset.eventSeq)));
          assert.equal(new Set(seqs).size, seqs.length, '同一动态不重复');
          assert.ok(seqs.includes(old[5]), '已展开的历史仍保留');
        }
      }],
      ['继续加载历史可抵达最早记录且没有页面脚本异常', async () => {
        while (await detail.locator('[data-act="more-events"]').count()) {
          const before = await detail.locator('[data-event-seq]').count();
          await detail.locator('[data-act="more-events"]').click();
          await expect.poll(() => detail.locator('[data-event-seq]').count()).toBeGreaterThan(before);
        }
        for (const seq of old) await expect(detail.locator(`[data-event-seq="${seq}"]`)).toHaveCount(1);
        assert.deepEqual(errors, []);
        assert.equal(server.serverErrors(), '');
      }]
    ]);
  } finally {
    releaseDelta();
    await browser?.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
