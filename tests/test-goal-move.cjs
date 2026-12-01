'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {startServer,ok,run}=require('./test-helpers.cjs');
(async()=>{
 const s=await startServer({legacyFixtures:false,env:{GUOQI_TODAY:'2026-12-20'}});
 const call=(who,m,u,b)=>s.rawCall(who,m,u,b),c=async(who,m,u,b)=>ok(await call(who,m,u,b));
 const root=async(title,extra={})=>(await c('owner','POST','/api/goals',{scope:'personal',kind:'action',title,ownerId:1,startDate:'2026-12-01',endDate:'2026-12-31',...extra})).result.id;
 const child=async(parentId,title,extra={})=>(await c('owner','POST','/api/goals',{parentId,kind:'action',title,ownerId:1,...extra})).result.id;
 const get=async id=>(await c('owner','GET','/api/goals/'+id)).goal;
 const move=async(id,parentId,extra={})=>c('owner','PATCH','/api/goals/'+id,{version:(await get(id)).version,parentId,...extra});
 let peer,outsider,company;
 try{await run('目标路径迁移边界与隐私',[
 ['初始化独立虚构组织与开放公司目标',async()=>{
  const setupToken=JSON.parse(fs.readFileSync(path.join(s.dir,'setup-token.json'))).token,password='虚构迁移测试密码20261201';
  await c('owner','POST','/api/setup',{name:'虚构迁移负责人',phone:'13900009901',password,setupToken});
  const user=async(key,phone)=>{const id=(await c('owner','POST','/api/users',{name:'虚构'+key,phone})).result.id;const link=(await c('owner','POST',`/api/admin/users/${id}/activation`,{})).result.path;const token=new URLSearchParams(link.split('?')[1]).get('token');await c('__anon','POST','/api/account/activate',{token,password});await c(key,'POST','/api/login',{phone,password});return id;};
  peer=await user('peer','13900009902');outsider=await user('outsider','13900009903');
  await c('owner','PUT','/api/settings',{openness:'open'});company=await root('虚构开放公司目标',{scope:'company'});
 }],
 ['相向并发移动不成环，同版本迁移仅一份成功且失败不改路径',async()=>{
  const a=await root('虚构并发A'),b=await root('虚构并发B');const [ra,rb]=await Promise.all([call('owner','PATCH','/api/goals/'+a,{version:1,parentId:b}),call('owner','PATCH','/api/goals/'+b,{version:1,parentId:a})]);assert.deepEqual([ra.status,rb.status].sort(),[200,400]);
  const fresh=await root('虚构过期版本'),t1=await root('虚构目标1'),t2=await root('虚构目标2');const results=await Promise.all([t1,t2].map(parentId=>call('owner','PATCH','/api/goals/'+fresh,{version:1,parentId})));assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);assert.equal((await get(fresh)).version,2);
 }],
 ['六层约束包含已归档下级，拒绝移动后仍可原地恢复历史树',async()=>{
  const a=await root('虚构含归档树'),archived=await child(a,'虚构归档下级'),leaf=await child(archived,'虚构归档孙级');await c('owner','POST',`/api/goals/${archived}/archive`,{version:(await get(archived)).version});
  let target=await root('虚构四层目的地');for(let i=2;i<=4;i++)target=await child(target,'虚构目的地'+i);
  const before=await get(a);const rejected=await call('owner','PATCH','/api/goals/'+a,{version:before.version,parentId:target});assert.equal(rejected.status,400);assert.match(rejected.json.error,/6 层/);assert.equal((await get(a)).parentId,null);assert.equal((await get(a)).version,before.version);
  await c('owner','POST',`/api/goals/${archived}/restore`,{});assert.equal((await get(leaf)).parentId,archived);
 }],
 ['移入公开路径不会泄露无权查看的原上级标题，授权人仍能追溯',async()=>{
  const secret=await root('虚构机密旧上级',{ownerId:peer}),item=await child(secret,'虚构可迁移子项',{ownerId:peer});
  assert.equal((await call('outsider','GET','/api/goals/'+secret)).status,404);
  const seq=(await c('owner','GET','/api/bootstrap')).data.seq;await move(item,company);
  const eventFor=async who=>(await c(who,'GET',`/api/events?goal=${item}`)).items.find(e=>e.type==='goal.updated'&&e.data.changes?.parentId);
  const hidden=await eventFor('outsider'),visible=await eventFor('owner');assert.ok(hidden);assert.equal(hidden.data.fromParentTitle,null);assert.equal(visible.data.fromParentTitle,'虚构机密旧上级');
  const delta=await c('outsider','GET','/api/delta?since='+seq);assert.ok(!JSON.stringify(delta).includes('虚构机密旧上级'));
 }],
 ['独立自主目标迁移同步活动及归档子树范围，恢复后不混用公司范围',async()=>{
  const source=await child(company,'虚构转自主根',{ownerId:peer}),leaf=await child(source,'虚构自主活动下级',{ownerId:peer}),archived=await child(source,'虚构自主归档下级',{ownerId:peer});await c('owner','POST',`/api/goals/${archived}/archive`,{version:(await get(archived)).version});
  await move(source,null,{scope:'personal'});assert.equal((await get(source)).scope,'personal');assert.equal((await get(source)).alignMode,'rollup');assert.equal((await get(leaf)).scope,'personal');assert.equal((await call('outsider','GET','/api/goals/'+source)).status,404);
  await c('owner','POST',`/api/goals/${archived}/restore`,{});assert.equal((await get(archived)).scope,'personal');
  const own=await c('peer','GET','/api/goals/'+leaf);assert.equal((await call('peer','PATCH','/api/goals/'+leaf,{version:own.goal.version,parentId:null,scope:'company'})).status,403);
 }],
 ['同单位迁移更新双端汇总并只产生一次新上级达成动态',async()=>{
  const a=await root('虚构原汇总',{kind:'measure',unit:'份',target:20}),b=await root('虚构新汇总',{kind:'measure',unit:'份',target:10}),leaf=await child(a,'虚构有进展子项',{kind:'measure',unit:'份',target:10});await c('owner','POST',`/api/goals/${leaf}/checkins`,{value:10,date:'2026-12-20',note:'虚构完成进展'});
  await move(leaf,b,{alignMode:'rollup'});assert.equal((await get(a)).stat.value,0);assert.equal((await get(b)).stat.value,10);let events=(await c('owner','GET',`/api/events?goal=${b}`)).items.filter(e=>e.type==='goal.achieved');assert.equal(events.length,1);
  await move(leaf,b,{alignMode:'rollup'});events=(await c('owner','GET',`/api/events?goal=${b}`)).items.filter(e=>e.type==='goal.achieved');assert.equal(events.length,1);
 }]
 ]);assert.equal(s.serverErrors(),'');}finally{await s.stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
