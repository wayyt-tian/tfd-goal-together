'use strict';
// 评论修改通过“撤回旧流水 + 新增流水”完成，全部使用真实账号协议和专用随机测试空间。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, ok, run } = require('./test-helpers.cjs');
(async()=>{
 const s=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'0',GUOQI_TODAY:'2026-11-26'}});
 const call=s.rawCall,password='虚构评论修订密码1234',people={};
 const get=async(who,url)=>ok(await call(who,'GET',url));
 const post=async(who,url,body)=>ok(await call(who,'POST',url,body));
 const checkin=(who,id,body)=>post(who,`/api/goals/${goal}/checkins`,{id,...body});
 const rewrite=(who,oldId,body)=>call(who,'POST',`/api/checkins/${oldId}/rewrite`,body);
 const notice=async who=>(await get(who,'/api/notifications')).items;
 const event=async(who,seq)=>(await get(who,'/api/events?event='+seq)).items[0];
 const row=id=>s.database.one('SELECT * FROM checkins WHERE id=?',id);
 const mention=(userId,name)=>({userId,start:0,end:name.length+1});
 const snapshot=async()=>{
  const out={};
  for(const [table,order] of [['checkins','ordinal'],['events','seq'],['notifications','id'],['goals','id'],['event_clock','id']])out[table]=await s.database.many('SELECT * FROM '+table+' ORDER BY '+order);
  return out;
 };
 async function addPerson(key,name,phone){
  people[key]=(await post('owner','/api/users',{name,phone})).result.id;
  const issued=await post('owner',`/api/admin/users/${people[key]}/activation`,{});
  const token=new URLSearchParams(issued.result.path.split('?')[1]).get('token');
  await post('anonymous','/api/account/activate',{token,password});await post(key,'/api/login',{phone,password});
 }
 let goal,parentSeq,otherParentSeq,oldSeq,newSeq,replySeq,numericSeq,visibleHistoryGoal;
 try{await run('评论撤回与修改重发',[
  ['真实账号与原评论、回复、数字进展准备',async()=>{
   const setupToken=JSON.parse(fs.readFileSync(path.join(s.dir,'setup-token.json'))).token;
   await post('owner','/api/setup',{setupToken,name:'虚构修订负责人',phone:'13900009501',password});
   await addPerson('author','虚构评论同事','13900009502');await addPerson('peer','虚构重发同事','13900009503');await addPerson('outside','虚构无关同事','13900009504');
   goal=(await post('owner','/api/goals',{scope:'company',kind:'measure',title:'虚构评论修订目标',unit:'件',target:100,startDate:'2026-11-01',endDate:'2026-11-30',memberIds:[people.author,people.peer]})).result.id;
   parentSeq=(await checkin('owner','edit-parent-comment',{note:'请确认样品信息'})).result.seq;
   otherParentSeq=(await checkin('owner','edit-other-parent',{note:'另一项说明'})).result.seq;
   numericSeq=(await checkin('author','edit-numeric-entry',{value:7,note:'虚构原始数字'})).result.seq;
   oldSeq=(await checkin('author','edit-original-comment',{note:'@虚构重发同事 请看旧版',mentions:[mention(people.peer,'虚构重发同事')]})).result.seq;
   replySeq=(await checkin('author','edit-original-reply',{note:'收到了，我来确认',replyTo:parentSeq})).result.seq;
   await post('peer',`/api/events/${oldSeq}/reaction`,{reaction:'get'});
   assert.equal((await get('owner','/api/goals/'+goal)).goal.stat.value,7);
  }],
  ['原作者权限在服务端判断，发起者和其他可见同事不能替别人修改',async()=>{
   const before=await snapshot();
   for(const id of ['edit-original-comment','edit-original-reply']){
    for(const who of ['owner','peer'])assert.equal((await rewrite(who,id,{id:'edit-unauthorized-new',note:'不允许修改'})).status,403);
    assert.equal((await rewrite('outside',id,{id:'edit-unauthorized-new',note:'看不到的记录'})).status,404);
   }
   assert.equal((await rewrite('anonymous','edit-original-comment',{id:'edit-unauthenticated',note:'未登录'})).status,401);
   assert.equal((await rewrite('author','missing-record',{id:'edit-missing-record',note:'不存在'})).status,404);
   assert.deepEqual(await snapshot(),before);
  }],
  ['新内容校验失败回滚旧撤回、事件、游标与通知',async()=>{
   const before=await snapshot();
   for(const body of [
    {id:'edit-invalid-empty',note:'   '},
    {id:'edit-invalid-mention',note:'@虚构无关同事 越权',mentions:[mention(people.outside,'虚构无关同事')]},
    {id:'edit-invalid-position',note:'@虚构重发同事 位置错了',mentions:[{...mention(people.peer,'虚构重发同事'),start:1}]},
    {id:'bad',note:'编号无效'},
    {id:'edit-original-comment',note:'不能复用旧编号'}
   ])assert.equal((await rewrite('author','edit-original-comment',body)).status,400);
   assert.deepEqual(await snapshot(),before,'即使已经在事务中撤回旧行，创建失败也必须完整回滚');
   assert.equal((await row('edit-original-comment')).voided_at,null);
   assert.equal((await event('peer',oldSeq)).data.note,'@虚构重发同事 请看旧版');
  }],
  ['修改重发追加新流水并软撤回旧流水，旧原文保留且不会带走旧反馈',async()=>{
   const beforeStat=(await get('owner','/api/goals/'+goal)).goal.stat;
   const since=(await get('author','/api/bootstrap')).data.seq;
   const result=ok(await rewrite('author','edit-original-comment',{id:'edit-new-comment',note:'@虚构重发同事 请以新版为准',mentions:[mention(people.peer,'虚构重发同事')]})).result;
   newSeq=result.seq;assert.equal(result.id,'edit-new-comment');assert.equal(result.rewrittenFrom,'edit-original-comment');
   const old=await row('edit-original-comment'),fresh=await row(result.id);
   assert.ok(old.voided_at);assert.equal(old.note,'@虚构重发同事 请看旧版');assert.equal(old.voided_by,people.author);
   assert.equal(fresh.note,'@虚构重发同事 请以新版为准');assert.equal(fresh.author_id,people.author);assert.equal(fresh.value,null);assert.equal(fresh.signal,null);
   const own=await event('author',oldSeq),other=await event('peer',oldSeq),updated=await event('peer',newSeq);
   assert.equal(own.data.note,old.note);assert.equal(own.data.mentions[0].userId,people.peer);assert.deepEqual(own.reactions,[]);
   assert.equal(other.data.note,'');assert.deepEqual(other.data.mentions,[]);assert.deepEqual(other.reactions,[]);
   assert.equal(updated.data.replaces,'edit-original-comment');assert.deepEqual(updated.reactions,[]);assert.equal(updated.data.replyTo,null);
   const stored=JSON.parse((await s.database.one('SELECT payload FROM events WHERE seq=?',oldSeq)).payload);
   assert.equal(stored.note,old.note);assert.equal(stored.mentions[0].userId,people.peer);assert.equal(stored.voided,true);
   assert.deepEqual((await notice('peer')).filter(n=>[oldSeq,newSeq].includes(n.event.seq)).map(n=>n.event.seq),[newSeq]);
   const delta=await get('peer','/api/delta?since='+since);
   assert.equal(delta.events.find(e=>e.seq===oldSeq).data.note,'');assert.ok(delta.events.some(e=>e.seq===newSeq));
   const afterStat=(await get('owner','/api/goals/'+goal)).goal.stat;
   for(const key of ['value','completion','updates','status'])assert.deepEqual(afterStat[key],beforeStat[key],key+' 不随纯评论修改改变');
  }],
  ['同一新编号并发重试幂等，重复请求不再次撤回或通知',async()=>{
   const body={id:'edit-idempotent-comment',note:'再次修订的同一条评论'};
   const responses=await Promise.all([rewrite('author','edit-new-comment',body),rewrite('author','edit-new-comment',body)]);
   for(const response of responses)ok(response);
   assert.equal(responses.filter(response=>response.json.result.duplicate).length,1);
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM checkins WHERE id=?',body.id)).n,1);
   const after=await snapshot();
   const retried=ok(await rewrite('author','edit-new-comment',{...body,note:'同编号不覆盖已有新原文'})).result;
   assert.equal(retried.duplicate,true);assert.equal((await row(body.id)).note,body.note);assert.deepEqual(await snapshot(),after);
   await post('author','/api/checkins/edit-new-comment/void',{restore:true});
   const restored=await snapshot();
   ok(await rewrite('author','edit-new-comment',body));assert.equal((await row('edit-new-comment')).voided_at,null,'重试不应再次撤回后来已恢复的旧行');assert.deepEqual(await snapshot(),restored);
   await post('author','/api/checkins/edit-new-comment/void',{});
  }],
  ['新编号必须属于同一原作者和替换来源，普通接口不能伪造替换关系',async()=>{
   const ordinary=await checkin('author','edit-ordinary-existing',{note:'普通独立留言',replaces:'edit-idempotent-comment'});
   assert.equal((await event('author',ordinary.result.seq)).data.replaces,undefined);
   await checkin('peer','edit-peer-existing',{note:'他人的普通留言'});
   const before=await snapshot();
   for(const id of ['edit-ordinary-existing','edit-peer-existing','edit-new-comment']){
    assert.equal((await rewrite('author','edit-idempotent-comment',{id,note:'冲突不能覆盖'})).status,409);
   }
   assert.equal((await call('author','POST',`/api/goals/${goal}/checkins`,{id:'edit-idempotent-comment',note:'不能用普通创建接口冒充重发重试',replaces:'edit-new-comment'})).status,409);
   assert.deepEqual(await snapshot(),before);
  }],
  ['回复修改继承原回复对象，忽略请求伪造的进度和来源字段',async()=>{
   const result=ok(await rewrite('author','edit-original-reply',{id:'edit-new-reply',note:'@虚构重发同事 我已确认新版',mentions:[mention(people.peer,'虚构重发同事')],replyTo:otherParentSeq,value:1000,signal:'help',date:'2099-01-01',replaces:'伪造来源'})).result;
   const item=await event('author',result.seq);assert.equal(item.data.replyTo,parentSeq);assert.equal(item.data.replaces,'edit-original-reply');assert.equal(item.data.value,null);assert.equal(item.data.signal,null);
   assert.equal((await row(result.id)).date,'2026-11-26');assert.equal((await get('owner','/api/goals/'+goal)).goal.stat.value,7);
   const ownerNotices=(await notice('owner')).filter(n=>n.kind==='reply');assert.ok(ownerNotices.some(n=>n.event.seq===result.seq && n.sourceEvent.seq===parentSeq));assert.ok(ownerNotices.every(n=>n.event.seq!==replySeq));
   await post('owner','/api/checkins/edit-parent-comment/void',{});
   const before=await snapshot();
   assert.equal((await rewrite('author','edit-new-reply',{id:'edit-reply-parent-unavailable',note:'原评论撤回后不能错误地改挂另一条'})).status,404);
   assert.deepEqual(await snapshot(),before);assert.equal((await row('edit-new-reply')).voided_at,null,'父评论不可回复时旧回复必须保持原状态');
   assert.ok((await notice('owner')).every(n=>n.event.seq!==result.seq));assert.ok((await notice('peer')).every(n=>n.event.seq!==result.seq));
   await post('owner','/api/checkins/edit-parent-comment/void',{restore:true});
   ok(await rewrite('author','edit-new-reply',{id:'edit-reply-parent-unavailable',note:'恢复原评论后可以重发'}));
  }],
  ['已撤回评论可重发，原撤回时间与原文保持不变',async()=>{
   const original=(await checkin('author','edit-already-voided',{note:'撤回后保留的原草稿'})).result.seq;
   await post('author','/api/checkins/edit-already-voided/void',{});
   const before=await row('edit-already-voided');
   const count=(await s.database.one("SELECT COUNT(*) AS n FROM events WHERE ref_id='edit-already-voided' AND type='checkin.voided'")).n;
   const result=ok(await rewrite('author','edit-already-voided',{id:'edit-after-withdrawn',note:'修改后的重新发送内容'})).result;
   assert.deepEqual(await row('edit-already-voided'),before);assert.equal((await event('author',original)).data.note,before.note);
   assert.equal((await s.database.one("SELECT COUNT(*) AS n FROM events WHERE ref_id='edit-already-voided' AND type='checkin.voided'")).n,count);
   assert.equal((await event('author',result.seq)).data.replaces,'edit-already-voided');
  }],
  ['数字进展和状态记录不能通过评论修改接口改写',async()=>{
   await checkin('author','edit-signal-entry',{note:'这是一条状态记录',signal:'ok'});
   const before=await snapshot();
   for(const id of ['edit-numeric-entry','edit-signal-entry'])assert.equal((await rewrite('author',id,{id:'edit-denied-progress',note:'不能改写增量流水'})).status,400);
   assert.deepEqual(await snapshot(),before);assert.equal((await event('author',numericSeq)).data.value,7);
   assert.equal((await get('owner','/api/goals/'+goal)).goal.stat.value,7);
  }],
  ['归档及失去查看权限后拒绝写入，不对无关人泄露记录是否归档',async()=>{
   const target=(await get('owner','/api/goals/'+goal)).goal;
   await post('owner',`/api/goals/${goal}/archive`,{version:target.version});
   const before=await snapshot();
   for(const action of ['void','rewrite']){
    const url=`/api/checkins/edit-after-withdrawn/${action}`;
    const body=action==='rewrite'?{id:'edit-after-archive',note:'不可操作归档目标'}:{};
    assert.equal((await call('author','POST',url,body)).status,409);
    for(const who of ['owner','peer','outside'])assert.equal((await call(who,'POST',url,body)).status,404);
   }
   assert.deepEqual(await snapshot(),before);
   await post('owner',`/api/goals/${goal}/restore`,{});
   const active=(await get('owner','/api/goals/'+goal)).goal;ok(await call('owner','PATCH',`/api/goals/${goal}`,{version:active.version,memberIds:[people.peer]}));
   const unavailable=await snapshot();
   for(const action of ['void','rewrite'])assert.equal((await call('author','POST',`/api/checkins/edit-after-withdrawn/${action}`,action==='rewrite'?{id:'edit-after-permission-loss',note:'已失去权限'}:{})).status,404);
   assert.deepEqual(await snapshot(),unavailable);
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM schema_migrations')).n,5,'评论修订不增加结构迁移');
  }],
  ['进展列表在分页前过滤撤权目标，不透露后续新标题且不挤占可见记录',async()=>{
   visibleHistoryGoal=(await post('author','/api/goals',{scope:'personal',kind:'action',title:'虚构仍可见历史目标',startDate:'2026-11-01',endDate:'2026-11-30'})).result.id;
   const visibleIds=[];
   for(let i=0;i<33;i++){
    const id='edit-history-visible-'+String(i).padStart(2,'0');visibleIds.push(id);
    await post('author',`/api/goals/${visibleHistoryGoal}/checkins`,{id,note:'虚构可见历史 '+i});
    await s.database.run('UPDATE checkins SET created_at=? WHERE id=?',new Date(Date.UTC(2026,10,20,1,0,i)).toISOString(),id);
   }
   let target=(await get('owner','/api/goals/'+goal)).goal;
   ok(await call('owner','PATCH',`/api/goals/${goal}`,{version:target.version,memberIds:[people.author,people.peer]}));
   for(let i=0;i<35;i++){
    const id='edit-history-private-'+String(i).padStart(2,'0');
    await post('author',`/api/goals/${goal}/checkins`,{id,note:'虚构后续失权历史 '+i});
    await s.database.run('UPDATE checkins SET created_at=? WHERE id=?',new Date(Date.UTC(2026,10,21,1,0,i)).toISOString(),id);
   }
   target=(await get('owner','/api/goals/'+goal)).goal;
   ok(await call('owner','PATCH',`/api/goals/${goal}`,{version:target.version,memberIds:[people.peer]}));
   target=(await get('owner','/api/goals/'+goal)).goal;
   ok(await call('owner','PATCH',`/api/goals/${goal}`,{version:target.version,title:'虚构撤权后的私密新标题'}));
   const beforeRows=(await s.database.one('SELECT COUNT(*) AS n FROM checkins WHERE author_id=?',people.author)).n;
   const first=await get('author','/api/checkins?month=2026-11');
   assert.equal(first.items.length,30,'撤权记录不应占用可见记录第一页');assert.ok(first.items.every(item=>item.goalId===visibleHistoryGoal));
   const second=await get('author','/api/checkins?month=2026-11&before='+encodeURIComponent(first.next));
   assert.equal(second.items.length,3);assert.ok(second.items.every(item=>item.goalId===visibleHistoryGoal));
   const actual=[...first.items,...second.items];assert.deepEqual(new Set(actual.map(item=>item.id)),new Set(visibleIds));
   assert.doesNotMatch(JSON.stringify(actual),/虚构撤权后的私密新标题|edit-history-private/);
   assert.ok((await get('author','/api/checkins')).items.every(item=>item.goalId===visibleHistoryGoal),'不带月份也必须按权限过滤');
   assert.deepEqual((await get('author','/api/checkins?month=2026-11&before='+encodeURIComponent(second.next))).items,[]);
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM checkins WHERE author_id=?',people.author)).n,beforeRows,'权限过滤不得删除原历史');
  }],
  ['有权查看的归档目标保留本人历史，无归档权限的撤权目标继续隐藏',async()=>{
   let target=(await get('author','/api/goals/'+visibleHistoryGoal)).goal;
   await post('author',`/api/goals/${visibleHistoryGoal}/archive`,{version:target.version});
   assert.ok((await get('author','/api/archived')).items.some(item=>item.id===visibleHistoryGoal));
   const records=await get('author','/api/checkins?month=2026-11');assert.equal(records.items.length,30);assert.ok(records.items.every(item=>item.goalId===visibleHistoryGoal && item.archived));
   target=(await get('owner','/api/goals/'+goal)).goal;
   await post('owner',`/api/goals/${goal}/archive`,{version:target.version});
   assert.ok((await get('author','/api/archived')).items.every(item=>item.id!==goal));
   assert.ok((await get('author','/api/checkins?month=2026-11')).items.every(item=>item.goalId!==goal),'自己曾写过记录不能单独获得归档查看权限');
  }]
 ]);assert.equal(s.serverErrors(),'');}finally{await s.stop();}
})().catch(error=>{console.error(error);process.exitCode=1;});
