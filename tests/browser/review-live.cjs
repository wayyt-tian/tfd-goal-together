'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium,expect}=require('@playwright/test');
const {startServer,ok,run}=require('../test-helpers.cjs');
(async()=>{
 const server=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'0',GUOQI_TODAY:'2026-11-30'}});
 const call=server.rawCall,password='虚构复盘同步密码1234',phones={owner:'13900009801',writer:'13900009802'};
 let browser,id,writer,other,owner,goalId;
 const errors=[],evidence=path.resolve('test-results/review-live');
 async function pageFor(who){const context=await browser.newContext({viewport:{width:1366,height:900},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(server.origin);await p.locator('[name=phone]').fill(phones[who]);await p.locator('[name=password]').fill(password);await p.locator('[type=submit]').click();await p.waitForSelector('.page.home');await p.goto(`${server.origin}/#/p/${id}/review?month=2026-11`);await expect(p.locator('[data-impact-snapshot]')).toBeVisible();return p;}
 const saved=async()=>ok(await call('writer','GET',`/api/reviews/${id}?month=2026-11`)).review;
 try{await run('周期复盘实时同步、草稿与版本冲突',[
  ['真实账号准备及同一成员的两个页面、上级页面',async()=>{
   fs.mkdirSync(evidence,{recursive:true});
   const token=JSON.parse(fs.readFileSync(path.join(server.dir,'setup-token.json'))).token;
   ok(await call('owner','POST','/api/setup',{setupToken:token,name:'虚构复盘负责人',phone:phones.owner,password}));
   id=ok(await call('owner','POST','/api/users',{name:'虚构复盘成员',phone:phones.writer})).result.id;
   const issued=ok(await call('owner','POST',`/api/admin/users/${id}/activation`,{}));
   const activation=new URLSearchParams(issued.result.path.split('?')[1]).get('token');
   ok(await call('anonymous','POST','/api/account/activate',{token:activation,password}));
   ok(await call('writer','POST','/api/login',{phone:phones.writer,password}));
   const parent=ok(await call('owner','POST','/api/goals',{scope:'company',kind:'action',title:'虚构复盘上层目标',startDate:'2026-11-01',endDate:'2026-11-30'})).result.id;
   goalId=ok(await call('owner','POST','/api/goals',{parentId:parent,ownerId:id,kind:'measure',title:'虚构复盘归档同步目标',unit:'件',target:10,startDate:'2026-11-01',endDate:'2026-11-30'})).result.id;
   browser=await chromium.launch();writer=await pageFor('writer');other=await pageFor('writer');owner=await pageFor('owner');
  }],
  ['上级保存后本人实时看到反馈，未发送自评草稿与焦点保留',async()=>{
   await writer.locator('[name=selfBreakthrough]').fill('尚未发送的虚构自评草稿');await writer.locator('[name=selfBreakthrough]').focus();
   await owner.locator('[data-tier=meets]').click();await owner.locator('[name=reviewerComment]').fill('虚构上级实时反馈');await owner.locator('[data-save-calibration]').click();
   await expect(writer.locator('.impact-readonly')).toContainText('虚构上级实时反馈');
   await expect(writer.locator('[name=selfBreakthrough]')).toHaveValue('尚未发送的虚构自评草稿');await expect(writer.locator('[name=selfBreakthrough]')).toBeFocused();
   assert.equal((await saved()).version,1);
  }],
  ['过期首建版本返回409，保留草稿并明确选择后保存，上级实时看到自评',async()=>{
   const response=writer.waitForResponse(r=>r.url().includes(`/api/reviews/${id}`)&&r.request().method()==='PUT');await writer.locator('[data-save-self-review]').click();assert.equal((await response).status(),409);
   await expect(writer.locator('[data-review-conflict=self]')).toBeVisible();await expect(writer.locator('[name=selfBreakthrough]')).toHaveValue('尚未发送的虚构自评草稿');
   assert.equal((await saved()).selfBreakthrough,'');await writer.locator('[data-keep-review-draft]').click();await writer.locator('[data-save-self-review]').click();
   await expect(owner.locator('.impact-readonly')).toContainText('尚未发送的虚构自评草稿');assert.equal((await saved()).version,2);
  }],
  ['两个页面同时编辑不覆盖未发送草稿，冲突可载入最新内容并继续，手机无溢出',async()=>{
   await expect(other.locator('[name=selfBreakthrough]')).toHaveValue('尚未发送的虚构自评草稿');
   await other.locator('[name=selfBreakthrough]').fill('另一页面保留的草稿');await writer.locator('[name=selfBreakthrough]').fill('先保存的新内容');await writer.locator('[data-save-self-review]').click();
   await expect(owner.locator('.impact-readonly')).toContainText('先保存的新内容');await expect(other.locator('[name=selfBreakthrough]')).toHaveValue('另一页面保留的草稿');
   await other.locator('[data-save-self-review]').click();await expect(other.locator('[data-review-conflict=self]')).toContainText('先保存的新内容');
   await other.setViewportSize({width:390,height:844});assert.equal(await other.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await other.locator('[data-review-conflict=self]').scrollIntoViewIfNeeded();await expect(other.locator('[data-review-conflict=self]')).toBeVisible();await other.screenshot({path:path.join(evidence,'review-conflict-390.png')});
   await other.locator('[data-load-review-latest]').click();await expect(other.locator('[name=selfBreakthrough]')).toHaveValue('先保存的新内容');
   await owner.locator('[name=reviewerComment]').fill('上级尚未发送的反馈草稿');
   await other.locator('[name=selfBreakthrough]').fill('确认新版后继续编辑');await other.locator('[data-save-self-review]').click();
   await expect(owner.locator('.impact-readonly')).toContainText('确认新版后继续编辑');await expect(owner.locator('[name=reviewerComment]')).toHaveValue('上级尚未发送的反馈草稿');
   assert.deepEqual(errors,[]);assert.equal(server.serverErrors(),'');await owner.screenshot({path:path.join(evidence,'review-live-1366.png')});
  }],
  ['目标归档后已打开快照移除旧条目，恢复后实时重新展示且反馈草稿保留',async()=>{
   const rows=page=>page.locator('.impact-goal-row').filter({hasText:'虚构复盘归档同步目标'});
   await expect(rows(owner).first()).toBeVisible();
   const goal=ok(await call('writer','GET','/api/goals/'+goalId)).goal;
   ok(await call('owner','POST',`/api/goals/${goalId}/archive`,{version:goal.version}));
   await expect(rows(owner)).toHaveCount(0);await expect(rows(writer)).toHaveCount(0);
   await expect(owner.locator('[name=reviewerComment]')).toHaveValue('上级尚未发送的反馈草稿');
   ok(await call('owner','POST',`/api/goals/${goalId}/restore`,{}));await expect(rows(owner).first()).toBeVisible();
   assert.deepEqual(errors,[]);
  }]
 ]);}finally{await browser?.close();await server.stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
