'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,expect}=require('@playwright/test');
const {startServer,ok,run}=require('../test-helpers.cjs');
(async()=>{
 const callbackServer=require('node:http').createServer((request,response)=>response.end('callback'));
 await new Promise(resolve=>callbackServer.listen(0,'127.0.0.1',resolve));
 const key=crypto.randomBytes(32).toString('hex'),origin='http://127.0.0.1:'+callbackServer.address().port,password='虚构浏览器身份密码1234';
 const server=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'1',CHUANGLANG_ORIGIN:origin,CHUANGLANG_IDENTITY_KEY:key}});
 const browser=await chromium.launch(),context=await browser.newContext(),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 const verifier=crypto.randomBytes(32).toString('base64url'),state=crypto.randomBytes(32).toString('base64url');
 const params=new URLSearchParams({redirect_uri:origin+'/api/auth/callback',state,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')});
 try{await run('浏览器统一身份登录返回',[
  ['深链授权登录后回到指定回调，不进入普通首页',async()=>{
   const setupToken=JSON.parse(fs.readFileSync(path.join(server.dir,'formal/setup-token.json'))).token;
   const owner=ok(await server.rawCall('owner','POST','/formal/api/setup',{name:'虚构回调负责人',phone:'13900009498',password,setupToken}));
   ok(await server.rawCall('owner','PUT','/formal/api/users/1',{version:owner.data.me.version,workbenchRole:'manager'}));
   await page.goto(server.origin+'/formal/api/chuanglang/authorize?'+params);
   await expect(page.locator('[name=phone]')).toBeVisible();
   await page.locator('[name=phone]').fill('13900009498');await page.locator('[name=password]').fill(password);await page.locator('[type=submit]').click();
   await page.waitForURL(origin+'/**');
   const callback=new URL(page.url());assert.equal(callback.searchParams.get('state'),state);
   const response=await fetch(server.origin+'/formal/api/chuanglang/token',{method:'POST',headers:{'Content-Type':'application/json','X-Chuanglang-Key':key},body:JSON.stringify({code:callback.searchParams.get('code'),code_verifier:verifier,redirect_uri:origin+'/api/auth/callback'})});
   assert.equal(response.status,200);assert.ok((await response.json()).access_token);
  }],
  ['已有登录直接恢复授权，拒绝跨域的登录返回地址',async()=>{
   await page.goto(server.origin+'/formal/?signin_return='+encodeURIComponent('/formal/api/chuanglang/authorize?'+params));
   await page.waitForURL(origin+'/**');assert.equal(new URL(page.url()).searchParams.get('state'),state);
   await page.goto(server.origin+'/formal/?signin_return='+encodeURIComponent('https://untrusted.invalid/'));
   await expect(page.locator('.page')).toBeVisible();assert.equal(new URL(page.url()).origin,server.origin);
   assert.deepEqual(errors,[]);
  }]
 ]);}finally{await context.close();await browser.close();await server.stop();await new Promise(resolve=>callbackServer.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
