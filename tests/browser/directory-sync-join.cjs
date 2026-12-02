'use strict';
// 浏览器端到端验证：飞书多级通讯录增量导入预览 → 一键生成团队统一入驻链接 → 零架构暴露盲填入驻（直接登录 & 无手机号待确认一键通过）→ 多断点无溢出
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('@playwright/test');
const { startServer, run } = require('../test-helpers.cjs');

const MAKE_CUSTOM_XLSX = `
import json, sys, zipfile
from xml.sax.saxutils import escape
rows = json.load(sys.stdin)
def col(i): return chr(65 + i)
body = ''.join('<row r="%d">%s</row>' % (r, ''.join('<c r="%s%d" t="inlineStr"><is><t>%s</t></is></c>' % (col(i), r, escape(str(v))) for i, v in enumerate(row) if str(v) != '')) for r, row in enumerate(rows, start=1))
sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>%s</sheetData></worksheet>' % body
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as book:
    book.writestr('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
    book.writestr('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="通讯录" sheetId="1" r:id="rId1"/></sheets></workbook>')
    book.writestr('xl/worksheets/sheet1.xml', sheet)
`;

(async () => {
  const s = await startServer({ legacyFixtures: false, env: { GUOQI_DUAL: '1', GUOQI_TODAY: '2026-11-26' } });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const PASS = '虚构浏览器入驻密码1234';

  async function pageFor(width = 1366, height = 900) {
    const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
    contexts.push(context);
    const p = await context.newPage();
    p.on('pageerror', e => errors.push(e.message));
    return p;
  }

  const ownerPage = await pageFor();
  let joinLink = '', joinCode = '';
  const capture = async (p, key) => {
    const out=path.resolve('test-results/directory-sync-join');fs.mkdirSync(out,{recursive:true});
    await p.waitForFunction(() => [...document.images].every(i => i.complete));
    await p.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
    await p.waitForFunction(() => !document.querySelector('#toasts .toast'), null, {timeout:7000});
    const mask=[p.locator('[data-invite-link]'),p.locator('[data-invite-code]')];
    if(await p.locator('[name=code]').count() && await p.locator('[name=code]').inputValue()) mask.push(p.locator('[name=code]'));
    await p.screenshot({path:path.join(out,key+'.png'),mask,maskColor:'#e6dfd6'});
  };


  try {
    await run('飞书多级同步与统一入驻浏览器流程', [
      ['初始化正式工作台并上传飞书四级架构通讯录完成增量预览与导入', async () => {
        await ownerPage.goto(s.origin + '/formal/');
        await ownerPage.locator('[name=name]').fill('虚构负责人闪哥');
        await ownerPage.locator('[name=phone]').fill('13900009601');
        await ownerPage.locator('[name=password]').fill(PASS);
        await ownerPage.locator('[name=confirmPassword]').fill(PASS);
        await ownerPage.locator('[name=setupToken]').fill(JSON.parse(fs.readFileSync(path.join(s.dir, 'formal/setup-token.json'), 'utf8')).token);
        await ownerPage.locator('[type=submit]').click();
        await ownerPage.waitForSelector('.page');

        const xlsxPath = path.join(s.dir, 'feishu-browser.xlsx');
        const rows = [
          ['*姓名', '用户ID', '国际电话区号', '手机号', '部门', '是否部门负责人', '直属上级', '员工状态', '职务'],
          ['虚构负责人闪哥', 'b_01', '+86', '13900009601', '虚构绝密公司名', '否', '', '已激活', 'CEO'],
          ['虚构亚伟', 'b_02', '', '', '虚构绝密公司名/AIE/AI应用', '是', '虚构负责人闪哥', '未激活', '应用负责人'],
          ['虚构伟森', 'b_03', '', '', '虚构绝密公司名/AIE/AI应用/AIGC方向', '否', '虚构亚伟', '未激活', 'AIGC研发'],
          ['虚构鹏飞', 'b_04', '+86', '13900009604', '虚构绝密公司名/内容业务/创意方向', '否', '13900009601', '已激活', '创意编导']
        ];
        const mk = spawnSync('python3', ['-c', MAKE_CUSTOM_XLSX, xlsxPath], { input: JSON.stringify(rows), encoding: 'utf8' });
        assert.equal(mk.status, 0, mk.stderr);

        await ownerPage.goto(s.origin + '/formal/#/admin/members');
        await ownerPage.locator('summary').filter({ hasText: '导入成员通讯录' }).click();
        await ownerPage.locator('input[type=file]').setInputFiles(xlsxPath);
        await ownerPage.locator('[data-sync-preview]').waitFor();
        const previewText = await ownerPage.locator('[data-sync-preview]').innerText();
        assert.match(previewText, /AIE\/AI应用\/AIGC方向/);
        assert.match(previewText, /未填手机号，可通过团队链接补绑/);
        await capture(ownerPage,'directory-preview-1366');

        await ownerPage.getByRole('button', { name: '确认导入', exact: true }).click();
        await ownerPage.locator('dialog[open] [data-ok]').click();
        await ownerPage.getByRole('heading', { name: '导入完成', exact: true }).waitFor();

        // 从导入完成引导一键生成团队统一入驻链接
        await ownerPage.getByRole('button', { name: /生成团队统一入驻链接/ }).click();
        await ownerPage.locator('[data-team-invite-active]').waitFor();
        joinLink = await ownerPage.locator('[data-invite-link]').inputValue();
        joinCode = (await ownerPage.locator('[data-invite-code]').innerText()).trim();
        assert.ok(joinLink.includes('#/join?t='));
        assert.match(joinCode, /^\d{6}$/);
      }],

      ['公开入驻页零架构暴露校验 + 已预填手机号成员核验后直接进入工作台', async () => {
        const pengfeiPage = await pageFor(390, 844);
        await pengfeiPage.goto(joinLink);
        await pengfeiPage.locator('[data-join-form]').waitFor();
        await capture(pengfeiPage,'public-join-390');

        // 零暴露核心断言：核验前绝不出现公司名、任何部门名或任何花名册姓名
        const htmlText = await pengfeiPage.locator('body').innerText();
        for (const secretWord of ['虚构绝密公司名', 'AIE', 'AI应用', 'AIGC方向', '创意方向', '虚构亚伟', '虚构伟森', '虚构鹏飞', '139****']) {
          assert.ok(!htmlText.includes(secretWord), `公开入驻页不应泄露内部信息：${secretWord}`);
        }
        assert.equal(await pengfeiPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, '手机端 #/join 零横向溢出');

        await pengfeiPage.locator('[name=code]').fill(joinCode);
        await pengfeiPage.locator('[name=name]').fill('虚构鹏飞');
        await pengfeiPage.locator('[name=phone]').fill('13900009604');
        await pengfeiPage.locator('[name=password]').fill(PASS);
        await pengfeiPage.locator('[name=confirmPassword]').fill(PASS);
        await pengfeiPage.locator('[type=submit]').click();

        // 路径 A 直接进入工作台首页
        await pengfeiPage.waitForSelector('.page.home');
        assert.match(await pengfeiPage.locator('.hero').innerText(), /鹏飞/);
      }],

      ['无手机号成员提交待确认申请 → 管理员实时看到并一键通过 → 成员直接登录', async () => {
        const yaweiPage = await pageFor();
        await yaweiPage.goto(joinLink);
        await yaweiPage.locator('[data-join-form]').waitFor();
        await yaweiPage.locator('[name=code]').fill(joinCode);
        await yaweiPage.locator('[name=name]').fill('虚构亚伟');
        await yaweiPage.locator('[name=phone]').fill('13900009602');
        await yaweiPage.locator('[name=password]').fill(PASS);
        await yaweiPage.locator('[name=confirmPassword]').fill(PASS);
        await yaweiPage.locator('[type=submit]').click();
        await yaweiPage.locator('[data-join-pending]').waitFor();
        await capture(yaweiPage,'join-pending-1366');

        // 负责人页面实时出现待确认入驻申请，点击一键全部通过
        await ownerPage.locator('[data-join-requests]').waitFor();
        assert.match(await ownerPage.locator('[data-join-requests]').innerText(), /虚构亚伟/);
        assert.match(await ownerPage.locator('[data-join-requests]').innerText(), /13900009602/);
        await ownerPage.locator('[data-approve-all]').click();
        await ownerPage.waitForFunction(() => !document.querySelector('[data-join-requests]'));

        // 亚伟无需二次设密，直接用刚才提交的手机号与密码登录
        await yaweiPage.locator('a.btn.primary').click();
        await yaweiPage.locator('[name=phone]').fill('13900009602');
        await yaweiPage.locator('[name=password]').fill(PASS);
        await yaweiPage.locator('[type=submit]').click();
        await yaweiPage.waitForSelector('.page.home');
      }],

      ['多级组织页及成员页在 1366px / 768px / 390px 三种宽度均无横向溢出与脚本异常', async () => {
        await ownerPage.goto(s.origin + '/formal/#/admin/org');
        await ownerPage.getByText('AIGC方向', { exact: true }).waitFor();
        for (const [w, h] of [[1366, 900], [768, 1024], [390, 844]]) {
          await ownerPage.setViewportSize({ width: w, height: h });
          for (const hash of ['#/admin/org', '#/admin/members']) {
            await ownerPage.goto(`${s.origin}/formal/${hash}`);
            await ownerPage.waitForSelector(`.admin .tabs a.on[href="${hash}"]`);
            if(hash.endsWith('org')) await ownerPage.getByText('AIGC方向',{exact:true}).waitFor();
            else await ownerPage.locator('[data-team-invite-active]').waitFor();
            if(w===390 && hash.endsWith('org')) assert.equal(await ownerPage.locator('.org-name b').evaluateAll(nodes=>nodes.some(n=>n.scrollWidth>n.clientWidth+1)),false,'手机端完整显示多级部门名称');
            const overflow = await ownerPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
            assert.equal(overflow, false, `${w}px 下 ${hash} 存在横向溢出`);
            await capture(ownerPage,hash.endsWith('org')?'organization-'+w:'members-'+w);
          }
        }
        assert.deepEqual(errors, []);
      }],
      ['同页账户导航：登录页与已登录页均可打开入驻链接，并能切换设置密码入口', async () => {
        const anon=await pageFor(390,844);
        await anon.goto(s.origin+'/formal/');await anon.locator('.auth-card [name=phone]').waitFor();
        await anon.goto(joinLink);await anon.locator('[data-join-form]').waitFor();
        assert.ok(!(await anon.locator('body').innerText()).includes('虚构绝密公司名'));
        await anon.goto(s.origin+'/formal/#/activate?token='+'a'.repeat(64));await anon.getByRole('heading',{name:'设置你的密码',exact:true}).waitFor();
        await anon.goto(joinLink);await anon.locator('[data-join-form]').waitFor();
        await ownerPage.goto(joinLink);await ownerPage.locator('[data-join-form]').waitFor();
        await ownerPage.goto(s.origin+'/formal/');await ownerPage.locator('.page.home').waitFor();assert.deepEqual(errors,[]);
      }]
    ]);
  } finally {
    for (const c of contexts) await c.close();
    await browser.close();
    await s.stop();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
