'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process');
const {temporarySchema,createDatabase}=require('../src/db/index.cjs');
const {startServer,run,APP}=require('./test-helpers.cjs');
(async()=>{
 const isolated=await temporarySchema('test'),db=createDatabase(isolated),dir=fs.mkdtempSync(path.join(os.tmpdir(),'goal-upgrade-005-'));
 let server,before;
 const tables=['users','goals','checkins','events','notifications','event_reactions','cheers'];
 async function snapshot(){const out={};for(const table of tables)out[table]=await db.many('SELECT * FROM '+table);return out;}
 try{await run('004到005增量迁移与历史保全',[
  ['旧结构含目标、流水、通知及反馈时，升级先生成可检查备份与报告',async()=>{
   await db.query('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
   for(const name of fs.readdirSync(path.join(APP,'src/db/migrations')).filter(n=>/^00[1-4]-.*\.sql$/.test(n)).sort()){
    await db.query(fs.readFileSync(path.join(APP,'src/db/migrations',name),'utf8'));await db.run('INSERT INTO schema_migrations(version) VALUES (?)',name);
   }
   await db.run("INSERT INTO users(name,phone,credential,role) VALUES ('虚构迁移负责人','13900009811','历史原始哈希','owner')");
   await db.run("INSERT INTO metadata(key,value) VALUES ('configured','1')");
   await db.run("INSERT INTO goals(id,scope,kind,title,start_date,end_date,owner_id,created_by,created_at,updated_at) VALUES ('migration-goal','company','action','虚构既有目标','2026-11-01','2026-11-30',1,1,now(),now())");
   await db.run("INSERT INTO checkins(id,goal_id,author_id,date,note,created_at) VALUES ('migration-comment','migration-goal',1,'2026-11-25','历史留言 @虚构同事',now())");
   const event=await db.run("INSERT INTO events(created_at,actor_id,type,goal_id,ref_id,payload) VALUES (now(),1,'checkin.created','migration-goal','migration-comment',?::jsonb)",JSON.stringify({comment:true,note:'历史留言 @虚构同事',mentions:[]}));
   await db.run("INSERT INTO notifications(user_id,actor_id,kind,event_seq,created_at,read_at) VALUES (1,1,'mention',?,now(),now())",event.id);
   await db.run("INSERT INTO event_reactions(event_seq,user_id,reaction,created_at,updated_at) VALUES (?,1,'like',now(),now())",event.id);
   await db.run('INSERT INTO cheers(event_seq,user_id,created_at) VALUES (?,1,now())',event.id);
   before=await snapshot();server=await startServer({legacyFixtures:false,dataDir:dir,env:{DATABASE_URL:isolated.url,DATABASE_SCHEMA:isolated.schema}});
   const report=JSON.parse(fs.readFileSync(path.join(dir,'migration-report.json')));assert.equal(report.status,'applied');assert.deepEqual(report.migrations,['005-workbench-upgrade.sql','006-directory-sync-and-join.sql']);
   const file=path.join(dir,'backups',report.backup);assert.equal(fs.readFileSync(file).subarray(0,5).toString(),'PGDMP');
   const list=cp.spawnSync('pg_restore',['--list',file],{encoding:'utf8'});assert.equal(list.status,0);
   const schema=cp.spawnSync('pg_restore',['--schema-only','--file=-',file],{encoding:'utf8'});assert.equal(schema.status,0);assert.ok(!schema.stdout.includes('CREATE TABLE '+isolated.schema+'.period_reviews'));
  }],
  ['所有旧列原样保留，新字段默认值正确且重复启动不再次迁移',async()=>{
   const after=await snapshot();
   for(const table of tables)for(let i=0;i<before[table].length;i++){
    const old=before[table][i],projected=Object.fromEntries(Object.keys(old).map(k=>[k,after[table][i][k]]));assert.deepEqual(projected,old,table+'旧字段保持原样');
   }
   assert.equal((await db.one('SELECT align_mode FROM goals')).align_mode,'rollup');assert.equal((await db.one('SELECT blocker FROM checkins')).blocker,'');
   for(const table of ['period_reviews','checkin_recognitions'])assert.equal((await db.one('SELECT COUNT(*) AS n FROM '+table)).n,0);
   assert.equal((await db.one('SELECT COUNT(*) AS n FROM schema_migrations')).n,6);
   const count=fs.readdirSync(path.join(dir,'backups')).length;await server.stop();server=null;
   server=await startServer({legacyFixtures:false,dataDir:dir,env:{DATABASE_URL:isolated.url,DATABASE_SCHEMA:isolated.schema}});
   assert.equal(fs.readdirSync(path.join(dir,'backups')).length,count);assert.equal((await db.one('SELECT COUNT(*) AS n FROM schema_migrations')).n,6);
  }]
 ]);}finally{await server?.stop();await db.close();await isolated.cleanup();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
