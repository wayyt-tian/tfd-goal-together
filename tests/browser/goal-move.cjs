'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium,expect}=require('@playwright/test');
const {startServer,ok,run}=require('../test-helpers.cjs');
(async()=>{
 const s=await startServer({legacyFixtures:false,env:{GUOQI_DEMO:'1',GUOQI_TODAY:'2026-11-25'}}),browser=await chromium.launch();
 const context=await browser.newContext({viewport:{width:1366,height:900},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));const dialog=()=>page.locator('dialog[open]:not(.closing)').last();
 const c=async(m,u,b)=>ok(await s.rawCall('owner',m,u,b));let source,target,item,leaf;
 const goal=async id=>(await c('GET','/api/goals/'+id)).goal;
 const go=async id=>{await page.goto(s.origin+'/#/g/'+id);await expect(page.locator('.goal-page')).toBeVisible();};
 const open=async id=>{await go(id);await page.locator('.more-menu > summary').click();await page.locator('.more-menu [data-act=move-goal]').click();await expect(dialog().locator('[data-move-list]')).toBeVisible();};
 const out=path.resolve('test-results/goal-move');fs.mkdirSync(out,{recursive:true});
 try{
  await c('POST','/api/demo/login',{userId:1});
  const root=async title=>(await c('POST','/api/goals',{scope:'personal',kind:'measure',title,unit:'份',target:100,ownerId:1,startDate:'2026-11-01',endDate:'2026-11-30'})).result.id;
  source=await root('虚构浏览器原上级');target=await root('虚构浏览器新上级');item=(await c('POST','/api/goals',{parentId:source,kind:'measure',title:'虚构浏览器移动项',unit:'份',target:10,ownerId:1})).result.id;leaf=(await c('POST','/api/goals',{parentId:item,kind:'action',title:'虚构不应可选的下级',ownerId:1})).result.id;
  const eq=s.jar.owner.cookie.indexOf('=');await context.addCookies([{name:s.jar.owner.cookie.slice(0,eq),value:s.jar.owner.cookie.slice(eq+1),url:s.origin,httpOnly:true,sameSite:'Strict'}]);
  await run('目标路径调整浏览器边界',[
   ['三端路径候选、空搜索、预览及键盘取消，取消不改变路径',async()=>{
    await open(item);await expect(dialog().locator(`[data-move-parent="${item}"]`)).toHaveCount(0);await expect(dialog().locator(`[data-move-parent="${leaf}"]`)).toHaveCount(0);
    await dialog().locator('[data-move-q]').fill('虚构绝不存在的目标');await expect(dialog().locator('[data-move-list]')).toContainText('没有找到');await expect(dialog().locator('[data-submit]')).toBeDisabled();await dialog().locator('[data-move-q]').fill('');
    await dialog().locator(`[data-move-parent="${target}"]`).click();await expect(dialog().locator('[data-move-preview]')).toContainText('虚构浏览器新上级');
    for(const width of [1366,768,390]){await page.setViewportSize({width,height:900});await expect(dialog()).toBeVisible();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await dialog().screenshot({path:path.join(out,`move-preview-${width}.png`)});}
    await dialog().press('Escape');await expect(page.locator('dialog[open]')).toHaveCount(0);assert.equal((await goal(item)).parentId,source);await page.setViewportSize({width:1366,height:900});
   }],
   ['远端更新后仍携带打开时版本，拒绝过期移动并保留所选路径',async()=>{
    await open(item);await dialog().locator(`[data-move-parent="${target}"]`).click();const before=await goal(item);await c('PATCH','/api/goals/'+item,{version:before.version,title:'虚构浏览器远端改名'});await expect(page.locator('.goal-head')).toContainText('虚构浏览器远端改名');
    const response=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/api/goals/'+item));await dialog().locator('[data-submit]').click();assert.equal((await response).status(),409);await expect(dialog().locator('.form-error')).toContainText('已更新');await expect(dialog().locator(`[data-move-parent="${target}"]`)).toHaveAttribute('aria-pressed','true');assert.equal((await goal(item)).parentId,source);await dialog().screenshot({path:path.join(out,'move-conflict-1366.png')});await dialog().press('Escape');await expect(page.locator('dialog[open]')).toHaveCount(0);
   }],
   ['编辑内容未保存时不丢弃草稿，提示先保存后再调整路径',async()=>{
    await go(item);await page.locator('.more-menu > summary').click();await page.locator('.more-menu [data-act=edit]').click();await dialog().locator('[name=title]').fill('虚构尚未保存的编辑');await dialog().locator('[data-open-move]').click();await expect(dialog().locator('[name=title]')).toHaveValue('虚构尚未保存的编辑');await expect(dialog().locator('.form-error')).toContainText('未保存内容已保留');const errorBox=await dialog().locator('.form-error').boundingBox();assert.ok(errorBox.y>=0&&errorBox.y+errorBox.height<=900,'草稿保护提示应出现在可见区域');await expect(page.locator('[data-move-list]')).toHaveCount(0);await dialog().screenshot({path:path.join(out,'edit-draft-preserved-1366.png')});await dialog().press('Escape');await expect(page.locator('dialog[open]')).toHaveCount(0);
   }],
   ['确认移动后旧路径移除、新路径含原下级，汇总和目标历史不丢失',async()=>{
    await c('POST',`/api/goals/${item}/checkins`,{value:3,note:'虚构浏览器移动前进展',date:'2026-11-25'});await open(item);await dialog().locator(`[data-move-parent="${target}"]`).click();await dialog().locator('[data-move-align=rollup]').click();await dialog().locator('[data-submit]').click();await expect(page.locator('dialog[open]')).toHaveCount(0);
    assert.equal((await goal(item)).parentId,target);assert.equal((await goal(leaf)).parentId,item);assert.equal((await goal(source)).stat.value,0);assert.equal((await goal(target)).stat.value,3);assert.ok((await c('GET',`/api/events?goal=${item}`)).items.some(e=>e.type==='checkin.created'&&e.data.note==='虚构浏览器移动前进展'));
    await go(target);await expect(page.locator(`.crow [data-act=move-goal][data-id="${item}"]`)).toBeVisible();await go(source);await expect(page.locator(`.crow [data-id="${item}"]`)).toHaveCount(0);assert.deepEqual(errors,[]);
   }]
  ]);
 }finally{await context.close();await browser.close();await s.stop();}
})().catch(e=>{console.error(e);process.exitCode=1});
