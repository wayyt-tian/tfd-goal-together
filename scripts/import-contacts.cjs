'use strict';
const {createDatabase}=require('../src/db/index.cjs');
const {importContacts}=require('../src/lib/directory.cjs');
(async()=>{
  const flags=new Set(process.argv.slice(2).filter(arg=>arg.startsWith('--')));
  const source=process.argv.slice(2).find(arg=>!arg.startsWith('--'));
  if(!source)throw new Error('请提供通讯录 XLSX 的路径；默认只预览，追加 --apply 才写入，追加 --sync 启用增量同步。');
  const db=createDatabase();
  const flexible=flags.has('--sync') || flags.has('--flexible');
  try {
    console.log(JSON.stringify(await importContacts(db,source,{
      apply:flags.has('--apply'),
      flexible,
      options:flexible?{
        overwriteManagers:flags.has('--overwrite-managers'),
        syncTitles:!flags.has('--keep-titles'),
        syncDepartmentManagers:flags.has('--sync-dept-managers'),
        deactivateMissing:flags.has('--deactivate-missing')
      }:{}
    }),null,2));
  }
  finally {await db.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
