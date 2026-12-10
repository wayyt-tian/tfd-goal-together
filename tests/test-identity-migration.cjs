'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {temporarySchema,createDatabase}=require('../src/db/index.cjs');
const {run}=require('./test-helpers.cjs');
(async()=>{
 const isolated=await temporarySchema('test'),db=createDatabase(isolated);
 const migrations=path.resolve(__dirname,'../src/db/migrations');
 try{await run('线上006到统一身份007迁移',[
  ['既有用户、密码与会话保留，新增字段使用默认值',async()=>{
   await db.query('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
   for(const file of fs.readdirSync(migrations).filter(n=>/^00[1-6]-/.test(n)).sort()){
    await db.query(fs.readFileSync(path.join(migrations,file),'utf8'));
    await db.run('INSERT INTO schema_migrations(version) VALUES (?)',file);
   }
   await db.run("INSERT INTO users(name,phone,credential,password_hash,role) VALUES ('虚构历史负责人','13900009499','原凭证','原密码哈希','owner')");
   await db.run('INSERT INTO sessions(token_hash,user_id,csrf,expires) VALUES (?,1,?,?)','a'.repeat(64),'旧会话校验码',Date.now()+60000);
   const before=await db.one('SELECT * FROM users WHERE id=1'),session=await db.one('SELECT * FROM sessions');
   await db.migrate();
   const after=await db.one('SELECT * FROM users WHERE id=1');
   assert.deepEqual(Object.fromEntries(Object.keys(before).map(k=>[k,after[k]])),before);
   assert.equal(after.workbench_role,'');assert.equal(after.workbench_available,true);
   assert.deepEqual(await db.one('SELECT * FROM sessions'),session);
   await db.run('INSERT INTO chuanglang_tokens(token_hash,session_hash) VALUES (?,?)','b'.repeat(64),session.token_hash);
   await assert.rejects(db.run('INSERT INTO chuanglang_tokens(token_hash,session_hash) VALUES (?,?)','b'.repeat(64),session.token_hash),e=>e.code==='23505');
   await db.run('DELETE FROM sessions WHERE token_hash=?',session.token_hash);
   assert.equal((await db.one('SELECT COUNT(*) AS n FROM chuanglang_tokens')).n,0);
  }],
  ['兼容局域网旧身份结构，重复执行不重置岗位与接单状态',async()=>{
   await db.run("UPDATE users SET workbench_role='ops',workbench_available=false WHERE id=1");
   await db.run("DELETE FROM schema_migrations WHERE version='007-shared-identity.sql'");
   await db.run("INSERT INTO schema_migrations(version) VALUES ('003-shared-identity.sql')");
   await db.migrate();await db.migrate();
   const row=await db.one('SELECT workbench_role,workbench_available FROM users WHERE id=1');
   assert.deepEqual(row,{workbench_role:'ops',workbench_available:false});
  }]
 ]);}finally{await db.close();await isolated.cleanup();}
})().catch(e=>{console.error(e);process.exitCode=1;});
