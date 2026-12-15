'use strict';
const assert = require('node:assert/strict');
const {chromium, expect} = require('@playwright/test');
const {startServer, ok, run} = require('../test-helpers.cjs');

(async () => {
  const server = await startServer({legacyFixtures:false,env:{GUOQI_DEMO:'1', GUOQI_TODAY:'2026-12-15'}});
  let browser;
  try {
    const api = async (method, path, body) => ok(await server.rawCall('owner',method,path,body));
    const create = async body => (await api('POST','/api/goals',{scope:'company',kind:'measure',unit:'件',target:100,startDate:'2026-11-01',endDate:'2026-12-31',...body})).result.id;
    const detail = id => api('GET','/api/goals/' + id);
    const personas = (await api('GET','/api/demo/personas')).personas;
    const member = personas[2];
    await api('POST','/api/demo/login',{userId:1});
    const root = await create({title:'虚构跨月交付'});
    const child = await create({title:'虚构交付小组', parentId:root, ownerId:member.userId, target:80});
    const skip = await create({title:'虚构临时项目',parentId:root,kind:'action',target:null});
    await create({title:'虚构临时子项',parentId:skip,kind:'action',target:null});
    await api('POST','/api/goals/' + root + '/checkins',{date:'2026-11-17',value:30});
    await api('POST','/api/goals/' + root + '/checkins',{date:'2026-12-05',value:10});
    const errors = [];
    browser = await chromium.launch();
    const login = async userId => {
      const page = await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
      page.on('pageerror',e => errors.push(e.message));
      await page.goto(server.origin);
      await page.locator('[data-user="' + userId + '"]').click();
      await expect(page.locator('.page.home')).toBeVisible();
      return page;
    };
    const page = await login(1);
    const peer = await login(member.userId);
    const button = name => page.getByRole('button',{name,exact:true});
    const go = (path,client=page) => client.goto(server.origin + '/#/' + path);
    const editor = page.locator('dialog.plan-sheet[open]');
    const facts = page.locator('[data-month-facts]');
    const checkWidth = async () => {
      for (const width of [1366,768,390,320]) {
        await page.setViewportSize({width,height:840});
        await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('html,dialog[open],.plan-scroll,.plan-controls')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))).toEqual([]);
      }
      await page.setViewportSize({width:1366,height:900});
    };
    let plan;
    await run('跨月协作和复用浏览器验证',[
      ['切月收起今日快捷填报，量化与行动项补记归所选月份，浏览未来月份时不默认写回今天', async () => {
        const metric = await create({title:'虚构跨期交货', scope:'personal', endDate:'2027-01-20'});
        const action = await create({title:'虚构跨期筹备', scope:'personal', kind:'action', target:null});
        const quick = id => page.locator('[data-act=inline-checkin][data-id="' + id + '"]');
        const dialog = page.locator('dialog[open]');
        const date = dialog.locator('[name=date]');
        await go('?month=2026-12');
        await quick(metric).click({timeout:8000});
        await expect(page.locator('[data-inline-checkin]')).toBeVisible();
        await button('上个月').click();
        await expect(page.locator('#goal-month')).toHaveValue('2026-11');
        await expect(page.locator('[data-inline-checkin]')).toHaveCount(0);
        for (const id of [metric,action]) {
          await quick(id).click();
          await expect(date).toHaveValue('2026-11-30');
          if (id === metric) await dialog.locator('[name=value]').fill('9');
          else await dialog.locator('[data-confidence=high]').click();
          await dialog.locator('[data-submit]').click();
          await expect(dialog).toHaveCount(0);
          const result = await detail(id);
          assert.equal(result.monthlyFacts[0].records,1);
          assert.equal(result.monthlyFacts[1].records,0);
        }
        await go('?month=2027-01');
        await expect(page.locator('#goal-month')).toHaveValue('2027-01');
        await quick(metric).click();
        await expect(date).toHaveValue('');
        await dialog.locator('[name=value]').fill('8');
        await dialog.locator('[data-submit]').click();
        await expect(dialog).toContainText('请选择进展实际发生的日期');
        await date.fill('2026-12-10');
        await dialog.locator('[data-submit]').click();
        await expect(dialog).toHaveCount(0);
        const result = await detail(metric);
        assert.deepEqual(result.monthlyFacts.map(row => row.value),[9,8,0]);
      }],
      ['跨月保留详情和页签，区分当月净增与整期累计，按实际日期补记',async () => {
        await go('g/' + root + '/path?month=2026-12');
        await expect(facts.locator('summary')).toContainText('+10 件');
        await expect(page.locator('.big-num')).toContainText('40');
        await button('上个月').click();
        await expect(page).toHaveURL(new RegExp(root + '/path.*month=2026-11'));
        await expect(facts.locator('summary')).toContainText('+30 件');
        await button('记一笔').click();
        const dialog = page.locator('dialog[open]');
        await expect(dialog.locator('[name=date]')).toHaveValue('2026-11-30');
        await dialog.locator('[name=value]').fill('7');
        await dialog.locator('[data-submit]').click();
        await expect(facts.locator('summary')).toContainText('+37 件');
        await facts.locator('summary').click();
        await checkWidth();
        await facts.getByText('2026年12月',{exact:true}).click();
        await expect(facts.locator('summary')).toContainText('+10 件');
        await expect(page.locator('.big-num')).toContainText('47');
      }],
      ['协作者按权限看路径，调整勾选分支和数字后可撤销预览并保留草稿', async () => {
        await go('g/' + root + '/path?month=2026-12',peer);
        await expect(peer.locator('.goal-head')).toBeVisible();
        await expect(peer.locator('[data-act="reuse-goal"]')).toHaveCount(0);
        await page.locator('[data-act="reuse-goal"]').click();
        await expect(editor.locator('input[type=month]')).toHaveValue('2027-01');
        await editor.locator('[data-plan-row="' + skip + '"] input[type=checkbox]').uncheck();
        await expect(editor.locator('[data-plan-row]')).toHaveCount(3);
        await editor.getByLabel('虚构跨月交付的名称').fill('虚构新年交付');
        await editor.getByLabel('虚构跨月交付的目标值').fill('150');
        await editor.getByLabel('虚构交付小组的目标值').fill('120');
        await expect(editor).toContainText('待分配 30 件');
        await checkWidth();
        await button('预览计划').click();
        await expect(editor).toContainText('略过 2 项');
        await expect(editor.locator('[data-plan-row]')).toHaveCount(2);
        await button('返回调整').click();
        await expect(editor.getByLabel('虚构交付小组的目标值')).toHaveValue('120');
        await button('更换虚构跨月交付的负责人').click();
        const picker = page.locator('dialog[open]').last();
        await picker.locator('[data-q]').fill(personas[1].name);
        await picker.locator('[data-person="' + personas[1].userId + '"]').click();
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        await expect(button('更换虚构跨月交付的负责人')).toContainText(personas[1].name);
      }],
      ['另一会话改动来源时拦住旧版，可核对新版、保留改数再生成', async () => {
        await api('PATCH','/api/goals/' + child,{version:(await detail(child)).goal.version,title:'虚构交付调整组'});
        await button('保留调整并刷新').click({timeout:8000});
        await expect(editor.getByLabel('虚构交付调整组的目标值')).toHaveValue('120');
        await button('预览计划').click();
        const saved = page.waitForResponse(r => r.url().endsWith('/reuse'));
        await button('确认创建').click();
        const response = await saved;
        const data = await response.json();
        assert.equal(response.status(),200,JSON.stringify(data.error));
        plan = data.result.id;
        assert.equal(data.result.count,2);
        await expect(page).toHaveURL(new RegExp(plan + '/path.*month=2027-01'));
        await expect(editor).toHaveCount(0);
        await expect(page.locator('.goal-head')).toContainText('虚构新年交付');
        await expect(page.locator('[data-related-cycles]')).toContainText('虚构跨月交付');
        const latest = (await detail(plan)).goal;
        assert.equal(latest.ownerId,personas[1].userId);
        assert.equal(latest.stat.value,0);
        assert.equal(latest.stat.assigned,120);
        assert.equal((await detail(root)).goal.stat.value,47);
        await expect(peer.locator('[data-related-cycles]')).toContainText('虚构新年交付');
        await page.locator('[data-related-cycles] summary').click();
        await checkWidth();
        await go('pulse?filter=mine&month=2027-01',peer);
        await expect(peer.locator('.plan-assignment')).toContainText('虚构交付调整组');
      }],
      ['上月入口可定位已有计划，禁止重复生成，不将当期记录写入新月份',async () => {
        await go('map?month=2027-01');
        await button('沿用上月目标').click();
        await page.getByRole('searchbox',{name:'搜索上月目标'}).fill('虚构跨月');
        await page.locator('.plan-options button').click();
        await expect(button('查看已有目标')).toBeVisible();
        await expect(button('预览计划')).toBeDisabled();
        await button('查看已有目标').click();
        await expect(page.locator('.goal-head')).toContainText('虚构新年交付');
        await expect(page.locator('.goal-head [data-act=checkin]')).toHaveCount(0);
        assert.deepEqual(errors,[]);
      }],
      ['从新计划继续复用，手机上误按退出可保留调整，明确放弃后没有新目标',async () => {
        await page.setViewportSize({width:390,height:844});
        await page.locator('[data-act="reuse-goal"]').click();
        await expect(editor.locator('input[type=month]')).toHaveValue('2027-02');
        const sourceDates = editor.getByText('2027-01-01 至 2027-01-31', {exact:true});
        await expect(sourceDates).toBeVisible();
        assert.ok(await sourceDates.evaluate(node => node.getBoundingClientRect().right <= innerWidth));
        const input = editor.getByLabel('虚构新年交付的目标值');
        await input.fill('160');
        await page.keyboard.press('Escape');
        await button('再想想').click();
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        await expect(input).toHaveValue('160');
        await button('预览计划').click();
        await editor.getByRole('button',{name:'关闭',exact:true}).click();
        await button('放弃调整').click();
        await expect(editor).toHaveCount(0);
        const latest = await detail(plan);
        assert.equal(latest.goal.target,150);
        assert.deepEqual(latest.relatedCycles.map(item => item.id),[root]);
        assert.deepEqual(errors,[]);
      }]
    ]);
  } finally {
    await browser?.close();
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
