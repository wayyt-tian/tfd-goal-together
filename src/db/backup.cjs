'use strict';
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
function postgresTool(db,program,args=[]) {
  const url=new URL(db.url);
  const env={...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGSSLMODE:url.searchParams.get('sslmode')||'prefer'};
  const version=spawnSync(program,['--version'],{encoding:'utf8'});
  if(version.status===0 && /\b16\./.test(version.stdout))return spawn(program,args,{env,stdio:['pipe','pipe','pipe']});
  const dockerArgs=['run','--rm','-i','--network','host'];
  for(const key of ['PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE','PGSSLMODE'])dockerArgs.push('-e',key);
  dockerArgs.push('postgres:16-alpine',program,...args);
  return spawn('docker',dockerArgs,{env,stdio:['pipe','pipe','pipe']});
}
async function prepareArchive(db) {
  await db.query("CREATE TABLE IF NOT EXISTS operational_backup_sets(id TEXT PRIMARY KEY,label TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),bytes BIGINT NOT NULL DEFAULT 0,ready BOOLEAN NOT NULL DEFAULT false)");
  await db.query("CREATE TABLE IF NOT EXISTS operational_backup_chunks(backup_id TEXT NOT NULL REFERENCES operational_backup_sets(id) ON DELETE CASCADE,ordinal INTEGER NOT NULL,data BYTEA NOT NULL CHECK(octet_length(data)<=65536),PRIMARY KEY(backup_id,ordinal))");
}
async function backupDatabase(db,label='manual') {
  await prepareArchive(db);
  const id=require('node:crypto').randomBytes(16).toString('hex');
  await db.run('INSERT INTO operational_backup_sets(id,label) VALUES (?,?)',id,label);
  const child=postgresTool(db,'pg_dump',['--format=custom','--no-owner','--no-acl','--schema='+db.schema,'--exclude-table='+db.schema+'.operational_backup_sets','--exclude-table='+db.schema+'.operational_backup_chunks']);
  child.stderr.resume();child.stdin.end();
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('数据库归档失败，请检查备份工具和数据库连接。')));});
  done.catch(()=>{});
  let ordinal=0,bytes=0;
  try {
    for await(const raw of child.stdout) {
      for(let start=0;start<raw.length;start+=65536) {
        const data=raw.subarray(start,start+65536);bytes+=data.length;
        if(bytes>100*1024*1024)throw new Error('回退归档超过 100 MB，请使用数据库平台的外部备份。');
        await db.run('INSERT INTO operational_backup_chunks(backup_id,ordinal,data) VALUES (?,?,?)',id,ordinal++,data);
      }
    }
    await done;
    await db.run('UPDATE operational_backup_sets SET bytes=?,ready=true WHERE id=?',bytes,id);
    await db.run("DELETE FROM operational_backup_sets WHERE id<>? AND (created_at<now()-interval '7 days' OR id NOT IN (SELECT id FROM operational_backup_sets WHERE ready ORDER BY created_at DESC LIMIT 3))",id);
    return 'pgbackup:'+id;
  } catch(error) {child.kill();await done.catch(()=>{});await db.run('DELETE FROM operational_backup_sets WHERE id=?',id);throw error;}
}
async function backupInfo(db,reference) {
  if(!/^pgbackup:[a-f0-9]{32}$/.test(reference||''))throw new Error('数据库归档编号无效。');
  const row=await db.one('SELECT * FROM operational_backup_sets WHERE id=? AND ready',reference.slice(9));
  if(!row)throw Object.assign(new Error('数据库归档已清理，请重新创建。'),{status:404});
  return row;
}
async function* readBackup(db,reference) {
  if(!/^pgbackup:[a-f0-9]{32}$/.test(reference||''))throw new Error('数据库归档编号无效。');
  const client=await db.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const row=(await client.query('SELECT * FROM operational_backup_sets WHERE id=$1 AND ready',[reference.slice(9)])).rows[0];
    if(!row)throw Object.assign(new Error('数据库归档已清理，请重新创建。'),{status:404});
    let ordinal=-1,bytes=0;
    for(;;) {
      const next=(await client.query('SELECT ordinal,data FROM operational_backup_chunks WHERE backup_id=$1 AND ordinal>$2 ORDER BY ordinal LIMIT 1',[row.id,ordinal])).rows[0];
      if(!next)break;
      if(next.ordinal!==ordinal+1)throw new Error('数据库归档分块不完整。');
      ordinal=next.ordinal;bytes+=next.data.length;yield next.data;
    }
    if(bytes!==row.bytes)throw new Error('数据库归档大小不完整。');
    await client.query('COMMIT');
  } finally {await client.query('ROLLBACK').catch(()=>{});client.release();}
}
module.exports={backupDatabase,backupInfo,readBackup,postgresTool};
