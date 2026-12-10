'use strict';
// 飞书多级组织增量同步 + 零架构暴露团队统一入驻链接端到端后端验证（全虚构测试数据）
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { startServer, ok, run } = require('./test-helpers.cjs');

const MAKE_CUSTOM_XLSX = `
import json, sys, zipfile
from xml.sax.saxutils import escape
rows = json.load(sys.stdin)
def col(i): return chr(65 + i)
body = ''.join('<row r="%d">%s</row>' % (r, ''.join('<c r="%s%d" t="inlineStr"><is><t>%s</t></is></c>' % (col(i), r, escape(str(v))) for i, v in enumerate(row) if str(v) != '')) for r, row in enumerate(rows, start=1))
sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>%s</sheetData></worksheet>' % body
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as book:
    book.writestr('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
    book.writestr('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="通讯录" sheetId="1" r:id="rId1"/></sheets></workbook>')
    book.writestr('xl/worksheets/sheet1.xml', sheet)
`;

function buildWorkbookBase64(dir, filename, rows) {
  const file = path.join(dir, filename);
  const res = spawnSync('python3', ['-c', MAKE_CUSTOM_XLSX, file], { input: JSON.stringify(rows), encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return { file, content: fs.readFileSync(file).toString('base64') };
}

(async () => {
  const s = await startServer({ legacyFixtures: false, env: { GUOQI_DUAL: '1', GUOQI_TODAY: '2026-11-26' } });
  const call = (who, method, url, body, headers) => s.rawCall(who, method, '/formal' + url, body, headers);
  const boot = async who => ok(await call(who, 'GET', '/api/bootstrap')).data;
  const users = async () => ok(await call('owner', 'GET', '/api/admin/users')).users;
  const PASS = '虚构团队入驻密码1234';
  const COMPANY = '虚构锅气玛特公司';
  const FEISHU_HEADER = ['*姓名', '用户ID', '国际电话区号', '手机号', '部门', '是否部门负责人', '直属上级', '员工状态', '职务'];
  const DENIED_MSG = '入驻信息核验未通过，请核对姓名、6 位入驻码及手机号，或联系管理员。';

  let inviteToken, inviteCode, goalRoot, goalChild;

  try {
    await run('飞书多级组织同步与团队统一入驻安全', [
      ['初始化正式负责人并校验最多五级部门树与防成环约束', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(s.dir, 'formal/setup-token.json'), 'utf8')).token;
        ok(await call('owner', 'POST', '/api/setup', { name: '虚构负责人Leo', phone: '13800008101', password: PASS, setupToken }));

        const d1 = ok(await call('owner', 'POST', '/api/departments', { name: '一级部' })).result.id;
        const d2 = ok(await call('owner', 'POST', '/api/departments', { name: '二级部', parentId: d1 })).result.id;
        const d3 = ok(await call('owner', 'POST', '/api/departments', { name: '三级部', parentId: d2 })).result.id;
        const d4 = ok(await call('owner', 'POST', '/api/departments', { name: '四级部', parentId: d3 })).result.id;
        const d5 = ok(await call('owner', 'POST', '/api/departments', { name: '五级部', parentId: d4 })).result.id;
        assert.equal((await call('owner', 'POST', '/api/departments', { name: '超限六级部', parentId: d5 })).status, 400);

        const d1Row = (await boot('owner')).departments.find(d => d.id === d1);
        assert.equal((await call('owner', 'PUT', `/api/departments/${d1}`, { name: '一级部', parentId: d3, version: d1Row.version })).status, 400);

        for (const id of [d5, d4, d3, d2, d1]) {
          const row = (await boot('owner')).departments.find(d => d.id === id);
          ok(await call('owner', 'DELETE', `/api/departments/${id}`, { version: row.version }));
        }
      }],

      ['飞书多级花名册首次导入：兼容无手机号成员、按姓名匹配上级、多部门主部门与部门负责人', async () => {
        const wb = buildWorkbookBase64(s.dir, 'feishu-init.xlsx', [
          ['飞书通讯录导出说明行'],
          FEISHU_HEADER,
          ['虚构负责人Leo', 'ou_001', '+86', '13800008101', COMPANY, '否', '', '已激活', '创始人'],
          ['虚构Kalvin', 'ou_002', '', '', `${COMPANY}/AIE`, '是', '虚构负责人Leo', '未激活', 'AIE负责人'],
          ['虚构亚伟', 'ou_003', '', '', `${COMPANY}/AIE/AI应用`, '是', '虚构Kalvin', '未激活', '应用负责人'],
          ['虚构伟森', 'ou_004', '', '', `${COMPANY}/AIE/AI应用/AIGC方向`, '否', '虚构亚伟', '未激活', 'AIGC工程师'],
          ['虚构鹏飞|Pengfei', 'ou_005', '+86', '13800008105', `${COMPANY}/内容业务/创意方向，${COMPANY}/AIE/AI应用`, '否', '13800008101', '已激活', '创意编导'],
          ['虚构文瀚', 'ou_006', '+86', '13800008106', `${COMPANY}/直播业务`, '是', '13800008101', '已激活', '自播负责人'],
          ['虚构历史离职', 'ou_007', '+86', '13800008107', `${COMPANY}/直播业务`, '否', '', '已离职', '场控']
        ]);

        const preview = ok(await call('owner', 'POST', '/api/admin/directory/preview', {
          content: wb.content,
          options: { overwriteManagers: true, syncTitles: true, syncDepartmentManagers: true, deactivateMissing: false }
        })).result;

        assert.equal(preview.summary.contacts, 6, '从未入库的历史离职行自动跳过');
        assert.equal(preview.summary.newUsers, 5);
        assert.equal(preview.summary.phonelessPendingCount, 3);
        assert.equal(preview.summary.newDepartments, 6);
        assert.deepEqual(preview.summary.changes.multiDeptUsers, ['虚构鹏飞']);
        assert.doesNotMatch(JSON.stringify(preview.summary), /1380000810\d/, '预览摘要中不含明文手机号');

        const applied = ok(await call('owner', 'POST', `/api/admin/directory/${preview.id}/apply`, {})).result.report;
        assert.equal(applied.reportingLines, 5);
        assert.equal(applied.syncedDeptManagers, 3);

        const list = await users();
        const kalvin = list.find(u => u.name === '虚构Kalvin');
        const yawei = list.find(u => u.name === '虚构亚伟');
        const weisen = list.find(u => u.name === '虚构伟森');
        const pengfei = list.find(u => u.name === '虚构鹏飞');
        assert.equal(kalvin.deptPath, 'AIE');
        assert.equal(yawei.deptPath, 'AIE / AI应用');
        assert.equal(weisen.deptPath, 'AIE / AI应用 / AIGC方向');
        assert.equal(weisen.managerId, yawei.id, '无手机号上级按唯一姓名成功建立汇报线');
        assert.equal(yawei.managerId, kalvin.id);
        assert.equal(pengfei.deptPath, '内容业务 / 创意方向', '多部门成员按首个部门归属主部门');

        const depts = (await boot('owner')).departments;
        const aie = depts.find(d => d.name === 'AIE');
        assert.equal(aie.managerId, kalvin.id, '部门负责人自动同步');

        // 创建一条在途目标挂在虚构文瀚名下，验证后续组织变更与离职同步绝对保留目标流水
        goalRoot = ok(await call('owner', 'POST', '/api/goals', {
          scope: 'company', kind: 'measure', title: '11月总GMV', unit: '万元', target: 500, startDate: '2026-11-01', endDate: '2026-11-30'
        })).result.id;
        const wenhan = list.find(u => u.name === '虚构文瀚');
        goalChild = ok(await call('owner', 'POST', `/api/goals/${goalRoot}/split`, {
          items: [{ ownerId: wenhan.id, title: '自播GMV', target: 200 }]
        })).result.ids[0];
        ok(await call('owner', 'POST', `/api/goals/${goalRoot}/checkins`, { value: 35, note: '首周成交' }));
      }],

      ['团队统一入驻链接：零枚举防探测、已预填手机号即刻登录、无手机号提交待审与一键全部通过', async () => {
        const created = ok(await call('owner', 'POST', '/api/admin/team-invite', { hours: 48 })).result.invite;
        inviteToken = new URLSearchParams(created.path.split('?')[1]).get('t');
        inviteCode = created.code;
        assert.match(inviteToken, /^[a-f0-9]{64}$/);
        assert.match(inviteCode, /^\d{6}$/);

        // 数据库不保存明文 token 与明文入驻码
        const rawRow = await s.database.one('SELECT * FROM team_invites WHERE id=?', created.id);
        assert.ok(!JSON.stringify(rawRow).includes(inviteToken));
        assert.ok(!JSON.stringify(rawRow).includes(inviteCode));

        // 路径 C：错误口令、不存在姓名、公司负责人、手机号不匹配全部返回完全一致的通用拒绝文案
        const badCases = [
          { token: inviteToken, code: '000000', name: '虚构鹏飞', phone: '13800008105', password: PASS },
          { token: inviteToken, code: inviteCode, name: '不存在的外人', phone: '13800008199', password: PASS },
          { token: inviteToken, code: inviteCode, name: '虚构负责人Leo', phone: '13800008101', password: PASS },
          { token: inviteToken, code: inviteCode, name: '虚构鹏飞', phone: '13800008188', password: PASS }
        ];
        for (const payload of badCases) {
          const r = await call('anon', 'POST', '/api/account/join', payload);
          assert.equal(r.status, 400);
          assert.equal(r.json.error, DENIED_MSG);
        }

        // 路径 A：已预填手机号的成员（支持花名册别名 Pengfei）核验通过后直接获得登录会话
        const joinedA = ok(await call('pengfei', 'POST', '/api/account/join', {
          token: inviteToken, code: inviteCode, name: 'Pengfei', phone: '13800008105', password: PASS
        }));
        assert.equal(joinedA.data.me.name, '虚构鹏飞');
        assert.ok(s.jar.pengfei?.cookie, '路径 A 直接下发登录态');

        // 已激活账号再次通过群链接提交会被拒绝，防止他人重置已激活成员密码
        const replayA = await call('anon', 'POST', '/api/account/join', {
          token: inviteToken, code: inviteCode, name: '虚构鹏飞', phone: '13800008105', password: '另一套密码123456'
        });
        assert.equal(replayA.status, 400);
        assert.equal(replayA.json.error, DENIED_MSG);

        // 文瀚也通过路径 A 入驻
        ok(await call('wenhan', 'POST', '/api/account/join', {
          token: inviteToken, code: inviteCode, name: '虚构文瀚', phone: '13800008106', password: PASS
        }));

        // 路径 B：无手机号成员（亚伟、伟森）盲填提交 → 进入待确认队列；Kalvin 模拟两条不同手机号冲突申请不会相互覆盖
        for (const [name, phone] of [
          ['虚构亚伟', '13800008103'],
          ['虚构伟森', '13800008104'],
          ['虚构Kalvin', '13800008102'],
          ['虚构Kalvin', '13800008192']
        ]) {
          const res = ok(await call('anon', 'POST', '/api/account/join', {
            token: inviteToken, code: inviteCode, name, phone, password: PASS
          }));
          assert.equal(res.pendingApproval, true);
        }

        const state = ok(await call('owner', 'GET', '/api/admin/team-invite'));
        assert.equal(state.pendingRequests.length, 4);
        assert.equal(state.pendingRequests.filter(r => r.ambiguous).length, 2, '同一成员两条不同手机号标记冲突');

        // 一键全部通过：自动通过无冲突的亚伟与伟森，保留冲突的 Kalvin 供人工核对
        const batch = ok(await call('owner', 'POST', '/api/admin/join-requests/approve', { approveAll: true })).result;
        assert.equal(batch.approvedCount, 2);
        assert.equal(batch.skippedAmbiguous, 1);

        // 亚伟与伟森立即用刚才设置的手机号和密码登录，且多级部门下级目标自动对 Kalvin/亚伟可见
        const yaweiLogin = ok(await call('yawei', 'POST', '/api/login', { phone: '13800008103', password: PASS })).data;
        assert.equal(yaweiLogin.access.role, 'lead');

        // 管理员核对后单独通过 Kalvin 的真实手机号 13800008102 → 全员激活完成，统一入驻链接自动关闭！
        const remaining = ok(await call('owner', 'GET', '/api/admin/team-invite')).pendingRequests;
        const realKalvinReq = remaining.find(r => r.phone === '13800008102');
        const finalApprove = ok(await call('owner', 'POST', '/api/admin/join-requests/approve', { id: realKalvinReq.id })).result;
        assert.equal(finalApprove.autoClosedInvite, true, '所有待配置成员激活后自动关闭群入驻链接');

        const afterState = ok(await call('owner', 'GET', '/api/admin/team-invite'));
        assert.equal(afterState.activeInvite, null);
        assert.equal(afterState.lastClosedReason, 'completed');

        const kalvinBoot = ok(await call('kalvin', 'POST', '/api/login', { phone: '13800008102', password: PASS })).data;
        const weisenId = (await users()).find(u => u.name === '虚构伟森').id;
        assert.ok(kalvinBoot.access.teamIds.includes(weisenId), '一级部门 AIE 负责人自动覆盖三级子部门 AIGC方向成员');
      }],

      ['组织架构二次变动增量同步：保留已补绑手机号、同步调岗汇报线、停用离职成员并完整保留目标', async () => {
        const wb2 = buildWorkbookBase64(s.dir, 'feishu-sync2.xlsx', [
          FEISHU_HEADER,
          ['虚构负责人Leo', 'ou_001', '+86', '13800008101', COMPANY, '否', '', '已激活', '创始人'],
          ['虚构Kalvin', 'ou_002', '', '', `${COMPANY}/AIE`, '是', '虚构负责人Leo', '已激活', 'AIE副总裁'],
          ['虚构亚伟', 'ou_003', '', '', `${COMPANY}/AIE/AI应用`, '是', '虚构Kalvin', '已激活', '应用总监'],
          ['虚构伟森', 'ou_004', '', '', `${COMPANY}/AIE/AI核心/大模型组`, '否', '虚构Kalvin', '已激活', '大模型工程师'],
          ['虚构鹏飞', 'ou_005', '+86', '13800008105', `${COMPANY}/AIE/AI应用/创意方向`, '否', '虚构亚伟', '已激活', 'AI创意专家'],
          ['虚构文瀚', 'ou_006', '+86', '13800008106', `${COMPANY}/直播业务`, '否', '13800008101', '已离职', '自播负责人']
        ]);

        const preview = ok(await call('owner', 'POST', '/api/admin/directory/preview', {
          content: wb2.content,
          options: { overwriteManagers: true, syncTitles: true, syncDepartmentManagers: true, deactivateMissing: false }
        })).result;

        assert.equal(preview.summary.deactivatedCount, 1);
        assert.equal(preview.summary.goalsOwnedByArchived, 1, '识别离职成员名下在途目标数');
        assert.ok(preview.summary.changes.reparentedDepartments.some(d => d.name === '创意方向'), '识别部门跨树迁移');

        ok(await call('owner', 'POST', `/api/admin/directory/${preview.id}/apply`, {
          options: { overwriteManagers: true, syncTitles: true, syncDepartmentManagers: true, deactivateMissing: false }
        }));

        const list = await users();
        const kalvin = list.find(u => u.name === '虚构Kalvin');
        const weisen = list.find(u => u.name === '虚构伟森');
        const wenhan = list.find(u => u.name === '虚构文瀚');
        assert.equal(kalvin.phone, '13800008102', '飞书表格未填手机号时保留工作台已绑定的登录手机号');
        assert.equal(kalvin.title, 'AIE副总裁', '职务同步更新');
        assert.equal(weisen.deptPath, 'AIE / AI核心 / 大模型组');
        assert.equal(weisen.managerId, kalvin.id, '直属上级从亚伟同步更新为 Kalvin');
        assert.equal(wenhan.active, false, '表内标记已离职成员自动停用');
        assert.equal((await call('wenhan', 'GET', '/api/bootstrap')).status, 401, '离职成员旧会话立即失效');
        assert.equal(ok(await call('owner', 'GET', `/api/goals/${goalRoot}`)).goal.stat.value, 35, '目标与进展数据丝毫无损');
        assert.equal(ok(await call('owner', 'GET', `/api/goals/${goalChild}`)).goal.ownerId, wenhan.id, '在途目标保留待负责人按需交接');
      }],

      ['通讯录确认必须沿用已预览策略，拒绝未展示的停用选项且不写入', async () => {
        const beforeUsers = await users();
        const wb=buildWorkbookBase64(s.dir,'strategy-boundary.xlsx',[FEISHU_HEADER,['虚构负责人Leo','ou_001','+86','13800008101',COMPANY,'否','','已激活','创始人']]);
        const preview=ok(await call('owner','POST','/api/admin/directory/preview',{content:wb.content,options:{deactivateMissing:false}})).result;
        const backupsBefore=(await s.database.one('SELECT COUNT(*) AS n FROM backups')).n;
        const rejected=await call('owner','POST',`/api/admin/directory/${preview.id}/apply`,{options:{deactivateMissing:true}});
        assert.equal(rejected.status,409);assert.match(rejected.json.error,/策略|预览/);
        assert.deepEqual(await users(),beforeUsers);assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM backups')).n,backupsBefore);assert.equal((await s.database.one('SELECT applied_at FROM directory_imports WHERE id=?',preview.id)).applied_at,null);
      }],
      ['团队链接激活后旧个人设置密码链接立即失效，已入驻会话保持有效', async () => {
        const userId=ok(await call('owner','POST','/api/users',{name:'虚构旧链接成员',phone:'13800008301'})).result.id;
        const oldLink=ok(await call('owner','POST',`/api/admin/users/${userId}/activation`,{})).result.path;
        const oldToken=new URLSearchParams(oldLink.split('?')[1]).get('token');
        const invite=ok(await call('owner','POST','/api/admin/team-invite',{})).result.invite;
        const token=new URLSearchParams(invite.path.split('?')[1]).get('t');
        ok(await call('old-link-user','POST','/api/account/join',{token,code:invite.code,name:'虚构旧链接成员',phone:'13800008301',password:PASS}));
        assert.equal((await call('anon','POST','/api/account/activate',{token:oldToken,password:'虚构不应生效的新密码1234'})).status,400);
        assert.equal((await call('old-link-user','GET','/api/bootstrap')).status,200);
      }],
      ['邀请创建者停用后旧团队链接失效，不激活账号也不暴露入驻信息', async () => {
        const id=ok(await call('owner','POST','/api/users',{name:'虚构邀请系统管理员',phone:'13800008302',role:'system_admin'})).result.id;
        const path=ok(await call('owner','POST',`/api/admin/users/${id}/activation`,{})).result.path;
        ok(await call('anon','POST','/api/account/activate',{token:new URLSearchParams(path.split('?')[1]).get('token'),password:PASS}));
        ok(await call('issuer','POST','/api/login',{phone:'13800008302',password:PASS}));
        const target=ok(await call('owner','POST','/api/users',{name:'虚构失效邀请成员',phone:'13800008303'})).result.id;
        const invite=ok(await call('issuer','POST','/api/admin/team-invite',{})).result.invite;
        const row=(await users()).find(u=>u.id===id);ok(await call('owner','PUT',`/api/users/${id}`,{version:row.version,active:false}));
        const res=await call('anon','POST','/api/account/join',{token:new URLSearchParams(invite.path.split('?')[1]).get('t'),code:invite.code,name:'虚构失效邀请成员',phone:'13800008303',password:PASS});
        assert.equal(res.status,400);assert.equal(res.json.error,DENIED_MSG);assert.equal((await s.database.one('SELECT password_hash FROM users WHERE id=?',target)).password_hash,null);
        assert.equal(ok(await call('owner','GET','/api/admin/team-invite')).activeInvite,null);
      }],
      ['部门整体移动校验全部现有下级高度，合法移动复用下级编号且无重复部门', async () => {
        const d=ok(await call('owner','POST','/api/departments',{name:'虚构迁移方向'})).result.id;
        const x=ok(await call('owner','POST','/api/departments',{name:'虚构迁移子组',parentId:d})).result.id;
        const y=ok(await call('owner','POST','/api/departments',{name:'虚构保留孙组',parentId:x})).result.id;
        ok(await call('owner','POST','/api/users',{name:'虚构方向成员',phone:'13800008304',departmentId:d}));
        ok(await call('owner','POST','/api/users',{name:'虚构子组成员',phone:'13800008305',departmentId:x}));
        const workbook=(depth,filename)=>buildWorkbookBase64(s.dir,filename,[FEISHU_HEADER,['虚构负责人Leo','ou_001','+86','13800008101',COMPANY,'否','','已激活','创始人'],['虚构方向成员','depth_d','+86','13800008304',COMPANY+'/'+depth+'/虚构迁移方向','否','','已激活',''],['虚构子组成员','depth_x','+86','13800008305',COMPANY+'/'+depth+'/虚构迁移方向/虚构迁移子组','否','','已激活','']]);
        const before=await s.database.many('SELECT * FROM departments ORDER BY id');
        const tooDeep=workbook('虚构目的1/虚构目的2/虚构目的3','too-deep-sync.xlsx');
        const rejected=await call('owner','POST','/api/admin/directory/preview',{content:tooDeep.content});assert.equal(rejected.status,400);assert.match(rejected.json.error,/五|5|层/);assert.deepEqual(await s.database.many('SELECT * FROM departments ORDER BY id'),before);
        const valid=workbook('虚构目的1/虚构目的2','valid-subtree-sync.xlsx');const preview=ok(await call('owner','POST','/api/admin/directory/preview',{content:valid.content})).result;
        ok(await call('owner','POST',`/api/admin/directory/${preview.id}/apply`,{}));
        const depts=await s.database.many('SELECT * FROM departments WHERE deleted=0 ORDER BY id');
        assert.equal(depts.find(v=>v.id===x).parent_id,d);assert.equal(depts.find(v=>v.id===y).parent_id,x);assert.equal(depts.filter(v=>v.parent_id===d&&v.name==='虚构迁移子组').length,1);
        const byId=new Map(depts.map(v=>[v.id,v]));let depth=0;for(let cur=byId.get(y);cur;cur=byId.get(cur.parent_id))depth++;assert.equal(depth,5);
      }],
      ['裸用户ID可匹配本次表格之外已有上级，差异预览与实际汇报线一致', async () => {
        const wb=buildWorkbookBase64(s.dir,'source-manager-id.xlsx',[FEISHU_HEADER,['虚构负责人Leo','ou_001','+86','13800008101',COMPANY,'否','','已激活','创始人'],['虚构ID汇报成员','literal_id_member','+86','13800008306',COMPANY+'/AIE','否','ou_002','已激活','']]);
        const preview=ok(await call('owner','POST','/api/admin/directory/preview',{content:wb.content,options:{overwriteManagers:true}})).result;assert.equal(preview.summary.unresolvedSupervisors,0);
        ok(await call('owner','POST',`/api/admin/directory/${preview.id}/apply`,{}));
        const list=await users();assert.equal(list.find(u=>u.name==='虚构ID汇报成员').managerId,list.find(u=>u.name==='虚构Kalvin').id);
      }],
      ['单手机号限流与单链接累计 20 次异常自动熔断保护', async () => {
        ok(await call('owner', 'POST', '/api/users', { name: '虚构待入驻新同学', phone: '13800008150' }));
        const fresh = ok(await call('owner', 'POST', '/api/admin/team-invite', { hours: 24 })).result.invite;
        const token = new URLSearchParams(fresh.path.split('?')[1]).get('t');

        // 20 个不同手机号的探测尝试触发邀请链接自动熔断（每个手机号仅试 1 次，先触发 20 次邀请级熔断）
        for (let i = 0; i < 20; i++) {
          const phone = `139000082${String(i).padStart(2, '0')}`;
          const r = await call('anon', 'POST', '/api/account/join', {
            token, code: '000000', name: '探测者' + i, phone, password: PASS
          });
          assert.equal(r.status, 400);
        }
        const status = ok(await call('owner', 'GET', '/api/admin/team-invite'));
        assert.equal(status.activeInvite, null, '累计 20 次核验失败自动熔断关闭链接');
        assert.equal(status.lastClosedReason, 'auto_circuit_breaker');

        // 熔断后即使输入完全正确的姓名、手机号与入驻码也拒绝入驻
        const afterTrip = await call('anon', 'POST', '/api/account/join', {
          token, code: fresh.code, name: '虚构待入驻新同学', phone: '13800008150', password: PASS
        });
        assert.equal(afterTrip.status, 400);

        // 单 IP + 单手机号连续 5 次失败触发 429 速率限制
        const fresh2 = ok(await call('owner', 'POST', '/api/admin/team-invite', { hours: 24 })).result.invite;
        const token2 = new URLSearchParams(fresh2.path.split('?')[1]).get('t');
        for (let i = 0; i < 5; i++) {
          assert.equal((await call('anon', 'POST', '/api/account/join', {
            token: token2, code: '000000', name: '暴力枚举', phone: '13900008999', password: PASS
          })).status, 400);
        }
        assert.equal((await call('anon', 'POST', '/api/account/join', {
          token: token2, code: '000000', name: '暴力枚举', phone: '13900008999', password: PASS
        })).status, 429);
      }]
    ]);
    const errors = s.serverErrors();
    if (errors) throw new Error(errors);
  } finally {
    await s.stop();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
