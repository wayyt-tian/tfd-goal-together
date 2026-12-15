'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {startServer,ok,run}=require('./test-helpers.cjs');

(async()=>{
 const key=crypto.randomBytes(32).toString('hex');
 const appOrigin='http://127.0.0.1:5182';
 const redirect=appOrigin+'/api/auth/callback';
 const s=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'1',CHUANGLANG_ORIGIN:appOrigin,CHUANGLANG_IDENTITY_KEY:key}});
 const password='虚构统一登录密码1234';
 const updateOwner=async fields=>{
  const {version}=ok(await call('owner','GET','/api/bootstrap')).data.me;
  return call('owner','PUT','/api/users/1',{version,...fields});
 };
 const call=(who,method,url,body,headers)=>s.rawCall(who,method,'/formal'+url,body,headers);
 const service=(method,url,body,token)=>call('service',method,'/api/chuanglang/'+url,body,{'X-Chuanglang-Key':key,...(token?{Authorization:'Bearer '+token}:{})});
 async function grant(cookie=s.jar.owner.cookie){
  const verifier=crypto.randomBytes(32).toString('base64url');
  const query=new URLSearchParams({redirect_uri:redirect,state:crypto.randomBytes(32).toString('base64url'),code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')});
  const response=await fetch(s.origin+'/formal/api/chuanglang/authorize?'+query,{headers:{Cookie:cookie},redirect:'manual'});
  assert.equal(response.status,303);
  const target=new URL(response.headers.get('location'),s.origin);
  return {verifier,target,code:target.searchParams.get('code')};
 }
 async function exchange(){const code=await grant();return ok(await service('POST','token',{code:code.code,code_verifier:code.verifier,redirect_uri:redirect})).access_token;}
 try{await run('共创台统一身份',[
  ['唯一账号目录与服务鉴权',async()=>{
   const token=JSON.parse(fs.readFileSync(path.join(s.dir,'formal/setup-token.json'))).token;
   ok(await call('owner','POST','/api/setup',{name:'虚构身份负责人',phone:'13900009401',password,setupToken:token}));
   assert.equal((await call('anonymous','GET','/api/chuanglang/directory')).status,401);
   assert.equal((await call('service','GET','/api/chuanglang/directory',undefined,{'X-Chuanglang-Key':'密'*key.length})).status,401);
   assert.deepEqual(ok(await service('GET','directory')).users,[]);
   assert.equal(ok(await call('owner','GET','/api/session')).data.access.workbenchRole,'');
   const denied=new URLSearchParams({redirect_uri:redirect,state:'s'.repeat(32),code_challenge:'v'.repeat(43)});
   const response=await fetch(s.origin+'/formal/api/chuanglang/authorize?'+denied,{headers:{Cookie:s.jar.owner.cookie,Accept:'text/html'},redirect:'manual'});
   assert.equal(response.status,403);
   assert.match(await response.text(),/还没有创浪屿访问权限/);
   assert.equal((await updateOwner({workbenchRole:'owner'})).status,400);
   ok(await updateOwner({workbenchRole:'manager'}));
   assert.equal(ok(await call('owner','GET','/api/session')).data.access.workbenchRole,'manager');
   const directory=ok(await service('GET','directory'));
   assert.equal(directory.users[0].role_override,'manager');
   assert.equal(directory.users.length,1);assert.equal(directory.users[0].id,1);assert.equal(directory.users[0].role,'manager');
   assert.doesNotMatch(JSON.stringify(directory),/password_hash|credential|csrf/);
  }],
  ['回调白名单、未登录跳转与授权码验证',async()=>{
   const anonymous=await grant('');assert.equal(anonymous.target.pathname,'/formal/');
   const invalid=await fetch(s.origin+'/formal/api/chuanglang/authorize?redirect_uri=https://invalid.example/callback',{redirect:'manual'});assert.equal(invalid.status,400);
   const code=await grant();
   assert.equal((await service('POST','token',{code:code.code,code_verifier:'a'.repeat(43),redirect_uri:redirect})).status,401);
   const result=ok(await service('POST','token',{code:code.code,code_verifier:code.verifier,redirect_uri:redirect}));
   assert.ok(result.expires_at>Date.now()/1000);
   assert.equal((await service('POST','token',{code:code.code,code_verifier:code.verifier,redirect_uri:redirect})).status,401);
   assert.equal(ok(await service('GET','session',undefined,result.access_token)).user_id,1);
  }],
  ['任一应用退出都会撤销同一会话',async()=>{
   const token=await exchange();ok(await service('POST','logout',{},token));
   assert.equal(ok(await call('owner','GET','/api/session')).authenticated,false);
   assert.equal((await service('GET','session',undefined,token)).status,401);
   ok(await call('owner','POST','/api/login',{phone:'13900009401',password}));
   const second=await exchange();ok(await call('owner','POST','/api/logout',{}));
   assert.equal((await service('GET','session',undefined,second)).status,401);
  }],
  ['改密立即撤销创浪屿凭据',async()=>{
   ok(await call('owner','POST','/api/login',{phone:'13900009401',password}));
   const token=await exchange();
   ok(await call('owner','POST','/api/account/password',{currentPassword:password,password:password+'新'}));
   assert.equal((await service('GET','session',undefined,token)).status,401);
   ok(await call('owner','POST','/api/login',{phone:'13900009401',password:password+'新'}));
  }],
  ['岗位权限唯一来源且只有负责人可配置',async()=>{
   const created=ok(await call('owner','POST','/api/users',{name:'虚构权限成员',phone:'13900009402',workbenchRole:'ops',workbenchAvailable:false})).result.id;
   const entry=ok(await service('GET','directory')).users.find(u=>u.id===created);
   assert.equal(entry.role,'ops');assert.equal(entry.available,false);
   const administrator=ok(await call('owner','POST','/api/users',{name:'虚构系统管理员',phone:'13900009403',role:'system_admin'})).result.id;
   assert.equal(ok(await service('GET','directory')).users.some(u=>u.id===administrator),false);
   const issued=ok(await call('owner','POST','/api/admin/users/'+administrator+'/activation',{}));
   const activationToken=new URLSearchParams(issued.result.path.split('?')[1]).get('token');
   ok(await call('activate','POST','/api/account/activate',{token:activationToken,password}));
   ok(await call('admin','POST','/api/login',{phone:'13900009403',password}));
   assert.equal((await call('admin','GET','/api/chuanglang/jump')).status,403);
   const before=(await s.database.one('SELECT version FROM users WHERE id=?',created)).version;
   assert.equal((await call('admin','PUT','/api/users/'+created,{version:before,workbenchRole:'manager'})).status,403);
   assert.equal((await call('admin','PUT','/api/users/'+created,{version:before,workbenchAvailable:true})).status,403);
   ok(await call('owner','PUT','/api/users/'+created,{version:before,workbenchRole:'marketing',workbenchAvailable:true}));
   const current=ok(await service('GET','directory')).users.find(u=>u.id===created);
   assert.equal(current.role,'marketing');assert.equal(current.available,true);
  }],
  ['暂停接单保留访问，换岗和撤权使旧授权码与会话失效',async()=>{
   const managerToken=await exchange();
   const pending=await grant();
   ok(await updateOwner({workbenchRole:'sales',workbenchAvailable:false}));
   assert.equal((await service('GET','session',undefined,managerToken)).status,401);
   assert.equal((await service('POST','token',{code:pending.code,code_verifier:pending.verifier,redirect_uri:redirect})).status,401);
   const salesToken=await exchange();
   const current=()=>service('GET','session',undefined,salesToken);
   const entry=ok(await current()).users.find(u=>u.id===1);
   assert.equal(entry.role,'sales');
   assert.equal(entry.available,false);
   ok(await updateOwner({workbenchAvailable:true}));
   assert.equal(ok(await current()).users.find(u=>u.id===1).available,true);
   ok(await updateOwner({workbenchRole:''}));
   assert.equal((await current()).status,401);
   assert.equal((await call('owner','GET','/api/chuanglang/jump')).status,403);
   const changes=ok(await call('owner','GET','/api/admin/audit?action=workbench.revoke')).items;
   assert.equal(changes[0].subjectLabel,'虚构身份负责人');
   assert.equal(ok(await call('owner','GET','/api/session')).authenticated,true);
   assert.equal(ok(await service('GET','directory')).users.some(u=>u.id===1),false);
   ok(await updateOwner({workbenchRole:'manager'}));
   assert.equal((await current()).status,401);
  }],
  ['旧版按部门推导的令牌和授权码不能绕过实时准入',async()=>{
   const before=await exchange();
   const pending=await grant();
   await s.database.run("UPDATE users SET workbench_role='' WHERE id=1");
   assert.equal((await service('GET','session',undefined,before)).status,403);
   assert.equal((await service('POST','token',{code:pending.code,code_verifier:pending.verifier,redirect_uri:redirect})).status,403);
  }]
 ]);}finally{await s.stop();}
})().catch(error=>{console.error(error);process.exitCode=1;});
