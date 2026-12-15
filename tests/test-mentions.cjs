'use strict';
// 真实手机号/密码协议；全部数据在专用测试库的随机隔离空间内。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, ok, run } = require('./test-helpers.cjs');
const { temporarySchema,createDatabase }=require('../src/db/index.cjs');
const { hashPassword }=require('../src/lib/accounts.cjs');
const { postgresTool }=require('../src/db/backup.cjs');
(async()=>{
 const s=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'0',GUOQI_TODAY:'2026-11-25'}});
 const call=s.rawCall, password='虚构协作测试密码1234',ids={};
 const get=async(who,url)=>ok(await call(who,'GET',url));
 const post=async(who,url,body)=>ok(await call(who,'POST',url,body));
 const notifications=(who,query='')=>get(who,'/api/notifications'+query);
 const boot=async who=>(await get(who,'/api/bootstrap')).data;
 const event=async(who,seq)=>(await get(who,'/api/events?event='+seq)).items[0];
 const mention=(id,name,start=0)=>({userId:id,start,end:start+name.length+1});
 async function person(key,name,phone){
  ids[key]=(await post('owner','/api/users',{name,phone})).result.id;
  const issued=await post('owner',`/api/admin/users/${ids[key]}/activation`,{});
  const token=new URLSearchParams(issued.result.path.split('?')[1]).get('token');
  await post('anonymous','/api/account/activate',{token,password});
  await post(key,'/api/login',{phone,password});
 }
 let goal,hidden,original,reply,mentionedReply;const deletionRecords=[];
 try{await run('评论提及、通知与反馈',[
  ['真实账号及同名同事准备，候选人按目标可见权限过滤',async()=>{
   const setupToken=JSON.parse(fs.readFileSync(path.join(s.dir,'setup-token.json'))).token;
   await post('owner','/api/setup',{setupToken,name:'虚构协作发起者',phone:'13900009601',password});
   await person('a','虚构同名同事','13900009602');await person('b','虚构同名同事','13900009603');await person('outside','虚构无关同事','13900009604');
   goal=(await post('owner','/api/goals',{scope:'company',kind:'measure',title:'虚构历史月协作',unit:'件',target:100,startDate:'2026-10-01',endDate:'2026-10-31',memberIds:[ids.a,ids.b]})).result.id;
   hidden=(await post('owner','/api/goals',{scope:'personal',kind:'action',title:'虚构不可见目标',startDate:'2026-11-01',endDate:'2026-11-30'})).result.id;
   const candidates=(await get('owner',`/api/goals/${goal}/mention-candidates`)).items;
   assert.deepEqual(candidates.map(p=>p.id),[ids.a,ids.b]);assert.ok(candidates.every(p=>Object.keys(p).sort().join(',')==='dept,id,name'));
   assert.equal((await call('outside','GET',`/api/goals/${goal}/mention-candidates`)).status,404);
   assert.equal((await get('owner',`/api/goals/${goal}/mention-candidates?q=不存在`)).items.length,0);
  }],
  ['结构化提及使用稳定成员编号，发送即通知且不受所选月限制',async()=>{
   original=(await post('owner',`/api/goals/${goal}/checkins`,{id:'collab-original',note:'@虚构同名同事 请查收样品',mentions:[mention(ids.a,'虚构同名同事')]})).result.seq;
   const page=await notifications('a','?month=2026-11');assert.equal(page.items.length,1);assert.equal(page.unreadCount,1);
   assert.equal(page.items[0].kind,'mention');assert.equal(page.items[0].event.seq,original);assert.equal(page.items[0].event.data.mentions[0].userId,ids.a);
   assert.equal((await boot('a')).notificationsUnread,1);assert.equal((await notifications('b')).unreadCount,0);
   assert.equal((await get('a','/api/events?month=2026-11')).items.length,0);
   assert.equal((await event('a',original)).data.note,'@虚构同名同事 请查收样品');
  }],
  ['非法提及、失权同事和伪造位置整体拒绝，不追加流水或通知',async()=>{
   const before=await s.database.one('SELECT COUNT(*) AS n FROM checkins');
   for(const mentions of [[mention(ids.outside,'虚构无关同事')],[{...mention(ids.a,'虚构同名同事'),start:1}], [{...mention(ids.a,'虚构同名同事'),end:999}], [{...mention(ids.a,'虚构同名同事'),userId:String(ids.a)}], null, Array(11).fill(mention(ids.a,'虚构同名同事'))]){
    assert.equal((await call('owner','POST',`/api/goals/${goal}/checkins`,{note:'@虚构同名同事 请查收',mentions})).status,400);
   }
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM checkins')).n,before.n);assert.equal((await notifications('a')).unreadCount,1);
   assert.equal((await call('outside','GET','/api/events?event='+original)).json.items.length,0);
  }],
  ['幂等提交及重复提及同一同事只发一份通知',async()=>{
   const note='@虚构同名同事 @虚构同名同事';
   const body={id:'collab-duplicate',note,mentions:[mention(ids.a,'虚构同名同事'),mention(ids.a,'虚构同名同事',8)]};
   for(const response of await Promise.all([call('owner','POST',`/api/goals/${goal}/checkins`,body),call('owner','POST',`/api/goals/${goal}/checkins`,body)]))ok(response);
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM checkins WHERE id=?',body.id)).n,1);
   assert.equal((await notifications('a')).items.length,2);
  }],
  ['阅读与反馈分别记录；只有收件人能标记自己的通知',async()=>{
   const item=(await notifications('a')).items.find(n=>n.event.seq===original);
   assert.equal((await call('b','POST',`/api/notifications/${item.id}/read`,{read:true})).status,404);
   const before=(await boot('a')).seq;
   await post('a',`/api/notifications/${item.id}/read`,{read:true});
   const read=(await notifications('a')).items.find(n=>n.id===item.id);assert.ok(read.readAt);assert.deepEqual(read.event.reactions,[]);
   assert.equal((await get('a','/api/delta?since='+before)).notificationsUnread,1);
   assert.equal((await notifications('a','?filter=unread')).items.length,1);
   await post('a',`/api/notifications/${item.id}/read`,{read:true});
   assert.equal((await get('a','/api/delta?since='+(await boot('a')).seq)).notificationsUnread,1);
  }],
  ['收到、赞、加油反馈可改可取消，发起者看到具体成员且重试不重复',async()=>{
   const before=(await boot('owner')).seq;
   for(const response of await Promise.all([call('a','POST',`/api/events/${original}/reaction`,{reaction:'get'}),call('a','POST',`/api/events/${original}/reaction`,{reaction:'get'})]))ok(response);
   let e=await event('owner',original);assert.deepEqual(e.reactions,[{key:'get',userIds:[ids.a]}]);
   assert.equal((await notifications('owner')).items.filter(n=>n.kind==='reaction').length,1);
   const delta=await get('owner','/api/delta?since='+before);assert.deepEqual(delta.events.find(e=>e.seq===original).reactions,e.reactions);assert.equal(delta.notificationsUnread,1);
   await post('a',`/api/events/${original}/reaction`,{reaction:'cheer'});await post('b',`/api/events/${original}/reaction`,{reaction:'like'});
   e=await event('owner',original);assert.deepEqual(e.reactions,[{key:'cheer',userIds:[ids.a]},{key:'like',userIds:[ids.b]}]);
   assert.equal((await notifications('owner')).items.filter(n=>n.kind==='reaction').length,2);
   assert.equal((await call('outside','POST',`/api/events/${original}/reaction`,{reaction:'cheer'})).status,404);
   assert.equal((await call('a','POST',`/api/events/${original}/reaction`,{reaction:'unknown'})).status,400);
   assert.equal((await call('a','POST',`/api/events/${original}/reaction`,{reaction:'ok'})).status,400,'新写入不再接受旧 OK');
   await post('a',`/api/events/${original}/reaction`,{reaction:null});
   assert.deepEqual((await event('owner',original)).reactions,[{key:'like',userIds:[ids.b]}]);
   assert.equal((await notifications('owner')).items.filter(n=>n.kind==='reaction').length,1);
  }],
  ['回复关联原评论并通知原作者；跨目标、无效及带数字回复拒绝',async()=>{
   reply=(await post('a',`/api/goals/${goal}/checkins`,{id:'collab-reply',note:'样品已收到，谢谢',replyTo:original})).result.seq;
   const item=(await notifications('owner')).items.find(n=>n.kind==='reply');assert.equal(item.event.seq,reply);assert.equal(item.sourceEvent.seq,original);assert.equal(item.event.data.replyTo,original);
   assert.equal((await call('owner','POST',`/api/goals/${hidden}/checkins`,{note:'错目标回复',replyTo:original})).status,404);
   assert.equal((await call('a','POST',`/api/goals/${goal}/checkins`,{note:'无效回复',replyTo:999999})).status,404);
   assert.equal((await call('a','POST',`/api/goals/${goal}/checkins`,{note:'带数字回复',value:1,replyTo:original})).status,400);
   assert.equal((await get('owner','/api/goals/'+goal)).goal.stat.value,0);
   mentionedReply=(await post('b',`/api/goals/${goal}/checkins`,{note:'📦 @虚构协作发起者 已查收',replyTo:original,mentions:[mention(1,'虚构协作发起者',3)]})).result.seq;
   const ownerNotices=(await notifications('owner')).items.filter(n=>n.event.seq===mentionedReply);
   assert.equal(ownerNotices.length,1,'回复和提及同一人不应重复通知');assert.equal(ownerNotices[0].kind,'mention');assert.equal(ownerNotices[0].sourceEvent.seq,original);
   assert.equal(ownerNotices[0].event.data.mentions[0].start,3,'表情前缀按 UTF-16 下标保留');

  }],
  ['通知分页不会跳过条目；筛选和编号格式严格校验',async()=>{
   const expected=(await notifications('a')).items.map(n=>n.id),actual=[];let before=null;
   do{const p=await notifications('a','?limit=1'+(before?'&before='+before:''));actual.push(...p.items.map(n=>n.id));before=p.next;}while(before);
   assert.deepEqual(actual,expected);
   for(const query of ['?before=oops','?before=1e3','?before=99999999999999999999','?filter=unknown'])assert.equal((await call('a','GET','/api/notifications'+query)).status,400);
   assert.equal((await call('a','GET','/api/events?event=oops')).status,400);
   assert.equal((await call('a','POST','/api/events/999999999999999999999999999999/reaction',{reaction:'ok'})).status,400);
  }],
  ['纯评论和文字回复仅原作者可撤回，公司负责人及目标创建者没有代删权限',async()=>{
   for(const body of [
    {id:'collab-delete-own-comment',note:'@虚构协作发起者 虚构待纠正评论',mentions:[mention(1,'虚构协作发起者')]},
    {id:'collab-delete-own-reply',note:'虚构待纠正文字回复',replyTo:original}
   ]){
    const seq=(await post('b',`/api/goals/${goal}/checkins`,body)).result.seq;
    deletionRecords.push({body,seq});
   }
   const beforeRows=await s.database.many('SELECT * FROM checkins WHERE id=ANY(?::text[]) ORDER BY id',deletionRecords.map(item=>item.body.id));
   const beforeSeq=(await boot('owner')).seq;
   for(const {body} of deletionRecords){
    assert.equal((await call('owner','POST',`/api/checkins/${body.id}/void`,{})).status,403,'公司负责人兼目标创建者也不能撤回成员的评论或回复');
    assert.equal((await call('a','POST',`/api/checkins/${body.id}/void`,{})).status,403,'其他协作者不能撤回别人的评论或回复');
    assert.equal((await call('outside','POST',`/api/checkins/${body.id}/void`,{})).status,404,'无目标查看权限时不泄露记录是否存在');
   }
   assert.deepEqual(await s.database.many('SELECT * FROM checkins WHERE id=ANY(?::text[]) ORDER BY id',deletionRecords.map(item=>item.body.id)),beforeRows);
   assert.equal((await boot('owner')).seq,beforeSeq,'被拒绝的撤回不推进事件游标');
   for(const {seq} of deletionRecords)await post('a',`/api/events/${seq}/reaction`,{reaction:'get'});
  }],
  ['作者软撤回保留原流水并隐藏正文和通知，新编号重发追加记录不覆盖旧行',async()=>{
   const beforeCount=(await s.database.one('SELECT COUNT(*) AS n FROM checkins')).n;
   const beforeSeq=(await boot('owner')).seq;
   const payloads=new Map();
   for(const {body,seq} of deletionRecords){
    payloads.set(seq,JSON.parse((await s.database.one('SELECT payload FROM events WHERE seq=?',seq)).payload));
    assert.ok((await notifications('owner')).items.some(item=>item.event.seq===seq));
    await post('b',`/api/checkins/${body.id}/void`,{reason:'虚构评论纠错'});
    const row=await s.database.one('SELECT * FROM checkins WHERE id=?',body.id);
    assert.equal(row.note,body.note);assert.equal(row.author_id,ids.b);assert.ok(row.voided_at);assert.equal(row.voided_by,ids.b);
    const raw=await s.database.one('SELECT * FROM events WHERE seq=?',seq);
    assert.equal(raw.type,'checkin.created');assert.equal(raw.ref_id,body.id);
    assert.deepEqual(JSON.parse(raw.payload),{...payloads.get(seq),voided:true},'只追加撤回标记，原评论事件正文、提及和回复来源保持不变');
    const mine=await event('b',seq),other=await event('owner',seq);
    assert.equal(mine.data.note,body.note,'作者仍可载入原文作为重新编辑草稿');
    assert.deepEqual(mine.data.mentions,payloads.get(seq).mentions);
    assert.equal(other.data.note,'');assert.deepEqual(other.data.mentions,[]);
    assert.ok(!JSON.stringify(other).includes(body.note),'非作者的动态响应不包含已撤回正文');
    assert.deepEqual(mine.reactions,[]);assert.deepEqual(other.reactions,[],'撤回后不展示历史表情结果');
    assert.ok(!(await notifications('owner')).items.some(item=>item.event.seq===seq));
    assert.ok(!(await notifications('b')).items.some(item=>item.event.seq===seq));
    assert.equal((await call('a','POST',`/api/events/${seq}/reaction`,{reaction:'cheer'})).status,404);
    assert.equal((await call('a','POST',`/api/goals/${goal}/checkins`,{note:'虚构撤回后回复',replyTo:seq})).status,404);
    assert.equal((await call('b','POST',`/api/checkins/${body.id}/void`,{})).status,409);
   }
   const delta=await get('owner','/api/delta?since='+beforeSeq);
   for(const {seq} of deletionRecords){
    const changed=delta.events.find(item=>item.seq===seq);assert.ok(changed?.data.voided);
    assert.equal(changed.data.note,'');assert.deepEqual(changed.data.mentions,[]);assert.deepEqual(changed.reactions,[]);
   }
   const resent=[];
   for(const {body,seq} of deletionRecords){
    const nextBody={...body,id:body.id+'-resent',note:body.note+'（虚构更正后重发）'};
    const next=(await post('b',`/api/goals/${goal}/checkins`,nextBody)).result;resent.push(next.id);
    assert.notEqual(next.id,body.id);assert.notEqual(next.seq,seq);
    const fresh=await event('owner',next.seq);assert.equal(fresh.data.note,nextBody.note);assert.ok(!fresh.data.voided);
    assert.ok((await notifications('owner')).items.some(item=>item.event.seq===next.seq));
    assert.equal((await s.database.one('SELECT note FROM checkins WHERE id=?',body.id)).note,body.note);
    assert.ok((await s.database.one('SELECT voided_at FROM checkins WHERE id=?',body.id)).voided_at);
   }
   assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM checkins')).n,beforeCount+2,'重发新增两条记录，原评论与原回复各自保留');
   assert.equal((await get('owner','/api/goals/'+goal)).goal.stat.value,0,'纯评论纠错不改变目标数字');
   for(const id of resent)await post('b',`/api/checkins/${id}/void`,{reason:'虚构纠错用例结束'});
  }],
  ['撤回隐藏提及及相关反馈/回复通知，恢复保留原流水和反馈',async()=>{
   await post('owner','/api/checkins/collab-original/void',{});
   assert.equal((await notifications('a')).items.some(n=>n.event.seq===original),false);
   assert.equal((await notifications('owner')).items.some(n=>n.event.seq===original || n.event.seq===mentionedReply || n.sourceEvent?.seq===original),false);
   assert.equal((await call('a','POST',`/api/events/${original}/reaction`,{reaction:'get'})).status,404);
   assert.equal((await call('a','POST',`/api/goals/${goal}/checkins`,{note:'撤回后回复',replyTo:original})).status,404);
   await post('owner','/api/checkins/collab-original/void',{restore:true});
   assert.equal((await notifications('a')).items.some(n=>n.event.seq===original),true);assert.deepEqual((await event('owner',original)).reactions,[{key:'like',userIds:[ids.b]}]);
   await post('a','/api/checkins/collab-reply/void',{});assert.equal((await notifications('owner')).items.some(n=>n.event.seq===reply),false);
  }],
  ['归档和权限收回即时隐藏通知，恢复后保留已读状态',async()=>{
   let g=(await get('owner','/api/goals/'+goal)).goal;
   await post('owner',`/api/goals/${goal}/archive`,{version:g.version});assert.equal((await notifications('a')).items.length,0);assert.equal((await boot('a')).notificationsUnread,0);
   await post('owner',`/api/goals/${goal}/restore`,{});assert.ok((await notifications('a')).items.some(n=>n.event.seq===original && n.readAt));
   g=(await get('owner','/api/goals/'+goal)).goal;ok(await call('owner','PATCH','/api/goals/'+goal,{version:g.version,memberIds:[ids.b]}));
   assert.equal((await notifications('a')).items.length,0);assert.equal((await boot('a')).notificationsUnread,0);
   assert.equal((await get('a','/api/events?event='+original)).items.length,0);
   assert.ok((await notifications('b')).items.length===0,'另一位同名成员不会收到 a 的提及通知');
  }],
  ['仅新增协作结构的升级先备份并保留已有目标、流水、点赞与已读状态',async()=>{
   const isolated=await temporarySchema('test'),db=createDatabase(isolated);let upgraded;
   try{
    await db.query('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for(const file of ['001-initial.sql','002-formal.sql']){
     await db.query(fs.readFileSync(path.resolve(__dirname,'../src/db/migrations',file),'utf8'));
     await db.run('INSERT INTO schema_migrations(version) VALUES (?)',file);
    }
    await db.run("INSERT INTO metadata(key,value) VALUES ('configured','1'),('revision','1')");
    await db.run("INSERT INTO users(id,name,phone,role,credential,password_hash) VALUES (1,'虚构升级负责人','13900009608','owner','原始旧哈希','保留原密码哈希')");
    await db.run("INSERT INTO goals(id,scope,kind,title,start_date,end_date,owner_id,created_by,created_at,updated_at) VALUES ('collab-migration-goal','company','measure','虚构升级目标','2026-11-01','2026-11-30',1,1,now(),now())");
    await db.run("INSERT INTO checkins(id,goal_id,author_id,date,value,note,created_at) VALUES ('collab-migration-checkin','collab-migration-goal',1,'2026-11-25',3,'原始备注@不转换',now())");
    const seq=(await db.run("INSERT INTO events(created_at,actor_id,type,goal_id,ref_id,payload) VALUES (now(),1,'checkin.created','collab-migration-goal','collab-migration-checkin','{\"note\":\"原始备注@不转换\"}')")).id;
    await db.run('INSERT INTO cheers(event_seq,user_id,created_at) VALUES (?,1,now())',seq);await db.run('INSERT INTO user_state(user_id,last_seen_seq,onboarded) VALUES (1,?,1)',seq);
    const before={};for(const table of ['goals','checkins','events','cheers','user_state','users'])before[table]=await db.many('SELECT * FROM '+table);
    upgraded=await startServer({legacyFixtures:false,env:{DATABASE_URL:isolated.url,DATABASE_SCHEMA:isolated.schema,GUOQI_DUAL:'0'}});
    const report=JSON.parse(fs.readFileSync(path.join(upgraded.dir,'migration-report.json')));
    assert.equal(report.status,'applied');assert.deepEqual(report.migrations,['003-collaboration.sql','004-reaction-cheer.sql','005-workbench-upgrade.sql','006-directory-sync-and-join.sql','007-shared-identity.sql','008-monthly-reuse.sql']);
    const dump=await require('./test-helpers.cjs').archiveBytes(db,report.backup);assert.equal(fs.existsSync(path.join(upgraded.dir,'backups')),false);
    for(const table of Object.keys(before)){
     const cols=before[table][0]?Object.keys(before[table][0]).map(k=>`"${k}"`).join(','):'*';
     assert.deepEqual(await db.many(`SELECT ${cols} FROM ${table}`),before[table],table+' 历史数据必须原样保留');
    }
    assert.equal((await db.one('SELECT COUNT(*) AS n FROM notifications')).n,0);assert.equal((await db.one('SELECT COUNT(*) AS n FROM event_reactions')).n,0);
   }finally{if(upgraded)await upgraded.stop();await db.close();await isolated.cleanup();}
  }],
  ['旧反馈升级先备份并保留原行，历史 OK 合并显示收到且可幂等修改和取消',async()=>{
   const isolated=await temporarySchema('test'),db=createDatabase(isolated);let upgraded;
   try{
    await db.query('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for(const file of ['001-initial.sql','002-formal.sql','003-collaboration.sql']){
     await db.query(fs.readFileSync(path.resolve(__dirname,'../src/db/migrations',file),'utf8'));
     await db.run('INSERT INTO schema_migrations(version) VALUES (?)',file);
    }
    await db.run("INSERT INTO metadata(key,value) VALUES ('configured','1'),('revision','1')");
    const passwordHash=await hashPassword(password);
    for(const [id,name,role,phone] of [[1,'虚构反馈负责人','owner','13900009610'],[2,'虚构旧反馈同事','member','13900009611'],[3,'虚构收到同事','member','13900009612']]){
     await db.run('INSERT INTO users(id,name,phone,role,password_hash) VALUES (?,?,?,?,?)',id,name,phone,role,passwordHash);
    }
    await db.run("INSERT INTO goals(id,scope,kind,title,start_date,end_date,owner_id,created_by,created_at,updated_at) VALUES ('reaction-migration-goal','company','action','虚构反馈升级目标','2026-11-01','2026-11-30',1,1,now(),now())");
    for(const id of [2,3])await db.run("INSERT INTO goal_members(goal_id,user_id,added_by,added_at) VALUES ('reaction-migration-goal',?,1,now())",id);
    await db.run("INSERT INTO checkins(id,goal_id,author_id,date,note,created_at) VALUES ('reaction-migration-checkin','reaction-migration-goal',1,'2026-11-25','请查收虚构样品',now())");
    const seq=(await db.run("INSERT INTO events(created_at,actor_id,type,goal_id,ref_id,payload) VALUES (now(),1,'checkin.created','reaction-migration-goal','reaction-migration-checkin','{\"note\":\"请查收虚构样品\",\"comment\":true}')")).id;
    for(const [id,reaction] of [[2,'ok'],[3,'get']]){
     await db.run('INSERT INTO event_reactions(event_seq,user_id,reaction,created_at,updated_at) VALUES (?,?,?,now(),now())',seq,id,reaction);
     await db.run("INSERT INTO notifications(user_id,actor_id,kind,event_seq,reaction,created_at) VALUES (1,?,'reaction',?,?,now())",id,seq,reaction);
    }
    const before={};for(const table of ['goals','goal_members','checkins','events','event_reactions','notifications','users'])before[table]=await db.many('SELECT * FROM '+table+' ORDER BY 1');
    upgraded=await startServer({legacyFixtures:false,env:{DATABASE_URL:isolated.url,DATABASE_SCHEMA:isolated.schema,GUOQI_DUAL:'0'}});
    const report=JSON.parse(fs.readFileSync(path.join(upgraded.dir,'migration-report.json')));
    assert.equal(report.status,'applied');assert.deepEqual(report.migrations,['004-reaction-cheer.sql','005-workbench-upgrade.sql','006-directory-sync-and-join.sql','007-shared-identity.sql','008-monthly-reuse.sql']);
    const dump=await require('./test-helpers.cjs').archiveBytes(db,report.backup);assert.equal(fs.existsSync(path.join(upgraded.dir,'backups')),false);
    const child=postgresTool(db,'pg_restore',['--schema-only','--file=-']);let backupSchema='',backupError='';
    child.stdout.on('data',chunk=>{backupSchema+=chunk;});child.stderr.on('data',chunk=>{backupError+=chunk;});
    const backupDone=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error('检查升级前备份失败：'+backupError)));});
    child.stdin.end(dump);await backupDone;
    assert.match(backupSchema,/event_reactions_reaction_check/);assert.match(backupSchema,/'ok'/);assert.doesNotMatch(backupSchema,/'cheer'/,'备份必须先于支持加油的约束变更');
    for(const table of Object.keys(before)){
     const cols=before[table][0]?Object.keys(before[table][0]).map(k=>`"${k}"`).join(','):'*';
     assert.deepEqual(await db.many(`SELECT ${cols} FROM ${table} ORDER BY 1`),before[table],table+' 升级不得改写历史原行');
    }
    for(const [who,phone] of [['owner','13900009610'],['old','13900009611'],['received','13900009612']])ok(await upgraded.rawCall(who,'POST','/api/login',{phone,password}));
    const readEvent=async()=>ok(await upgraded.rawCall('owner','GET','/api/events?event='+seq)).items[0];
    assert.deepEqual((await readEvent()).reactions,[{key:'get',userIds:[2,3]}],'历史 OK 和收到应合并，不得映射成加油');
    const notices=ok(await upgraded.rawCall('owner','GET','/api/notifications')).items;
    assert.equal(notices.length,2);assert.ok(notices.every(item=>item.reaction==='get' && item.event.reactions[0].key==='get'));
    const previousSeq=(await db.one('SELECT value FROM event_clock WHERE id=1')).value;
    ok(await upgraded.rawCall('old','POST',`/api/events/${seq}/reaction`,{reaction:'get'}));
    assert.equal((await db.one('SELECT value FROM event_clock WHERE id=1')).value,previousSeq,'历史 OK 再设为收到应幂等，不再新增事件或通知');
    assert.deepEqual(await db.many('SELECT * FROM event_reactions ORDER BY 1'),before.event_reactions);assert.deepEqual(await db.many('SELECT * FROM notifications ORDER BY 1'),before.notifications);
    assert.equal((await upgraded.rawCall('old','POST',`/api/events/${seq}/reaction`,{reaction:'ok'})).status,400);
    ok(await upgraded.rawCall('old','POST',`/api/events/${seq}/reaction`,{reaction:'cheer'}));
    assert.deepEqual((await readEvent()).reactions,[{key:'cheer',userIds:[2]},{key:'get',userIds:[3]}]);
    assert.ok(ok(await upgraded.rawCall('owner','GET','/api/notifications')).items.some(item=>item.actorId===2 && item.reaction==='cheer'));
    ok(await upgraded.rawCall('old','POST',`/api/events/${seq}/reaction`,{reaction:null}));
    assert.deepEqual((await readEvent()).reactions,[{key:'get',userIds:[3]}]);
    // 再准备一条旧 OK，直接取消也应沿用原记录对应的成员身份。
    await db.run("UPDATE event_reactions SET reaction='ok' WHERE user_id=3");
    ok(await upgraded.rawCall('received','POST',`/api/events/${seq}/reaction`,{reaction:null}));
    assert.deepEqual((await readEvent()).reactions,[]);assert.equal(ok(await upgraded.rawCall('owner','GET','/api/notifications')).items.length,0);
    assert.equal(upgraded.serverErrors(),'');
   }finally{if(upgraded)await upgraded.stop();await db.close();await isolated.cleanup();}
  }],
  ['正式与演示收件箱及会话隔离',async()=>{
   const dual=await startServer({legacyFixtures:false,env:{GUOQI_DUAL:'1',GUOQI_TODAY:'2026-11-25'}});
   try{
    const token=JSON.parse(fs.readFileSync(path.join(dual.dir,'formal/setup-token.json'))).token;
    ok(await dual.rawCall('formal','POST','/formal/api/setup',{setupToken:token,name:'虚构隔离负责人',phone:'13900009609',password}));
    ok(await dual.rawCall('demo','POST','/demo/api/demo/login',{userId:1}));
    assert.equal(ok(await dual.rawCall('formal','GET','/formal/api/notifications')).items.length,0);
    assert.equal(ok(await dual.rawCall('demo','GET','/demo/api/notifications')).items.length,0);
    assert.equal((await dual.rawCall('cross','GET','/formal/api/notifications',undefined,{Cookie:dual.jar.demo.cookie})).status,401);
   }finally{await dual.stop();}
  }]
 ]);assert.equal(s.serverErrors(),'');}finally{await s.stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
