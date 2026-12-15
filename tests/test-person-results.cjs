'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {startServer, ok, run} = require('./test-helpers.cjs');

(async () => {
  const s = await startServer({legacyFixtures: false, env: {GUOQI_TODAY: '2028-03-12', GUOQI_DUAL: '0'}});
  const api = async (...args) => ok(await s.rawCall(...args));
  const password = '虚构个人成果验收密码2028';
  const ids = {};
  async function account(key, suffix, extra = {}) {
    const phone = '1390000950' + suffix;
    const user = await api('owner', 'POST', '/api/users', {phone, name: '虚构' + key, ...extra});
    ids[key] = user.result.id;
    const link = (await api('owner', 'POST', '/api/admin/users/' + ids[key] + '/activation', {})).result.path;
    const token = new URLSearchParams(link.split('?')[1]).get('token');
    await api('anon', 'POST', '/api/account/activate', {token, password});
    await api(key, 'POST', '/api/login', {phone, password});
  }
  const create = async (title, options = {}) => (await api('owner', 'POST', '/api/goals', {
    scope: 'company', kind: 'measure', title, unit: '件', target: 100, ownerId: ids.member,
    startDate: '2027-12-20', endDate: '2028-03-10', ...options
  })).result.id;
  const record = async (goal, date, body, who = 'member') => (await api(who, 'POST', '/api/goals/' + goal + '/checkins', {date, ...body})).result.id;
  const url = (from = '2027-12', to = '2028-03', target = ids.member) => '/api/people/' + target + '/results?from=' + from + '&to=' + to;
  const results = (who = 'member', ...range) => api(who, 'GET', url(...range));
  const snapshot = month => api('owner', 'GET', '/api/reviews/' + ids.member + '?month=' + month);
  const get = (data, id) => data.goals.find(g => g.id === id);
  let department, root, branch, collab, action, reversal, progress;
  try {
    await run('个人跨期目标与结果', [
      ['本人、上级、上层部门主管与公司负责人可查，拒绝未登录、同级和系统管理员，响应禁止缓存', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(s.dir, 'setup-token.json'))).token;
        await api('owner', 'POST', '/api/setup', {name: '虚构负责人', phone: '13900009501', password, setupToken});
        await account('manager', 2);
        await account('director', 3);
        department = (await api('owner', 'POST', '/api/departments', {name: '虚构一级部门', managerId: ids.director})).result.id;
        const team = (await api('owner', 'POST', '/api/departments', {name: '虚构小组', parentId: department})).result.id;
        await account('member', 4, {title: '虚构业务岗', departmentId: team, managerId: ids.manager});
        await account('peer', 5, {departmentId: team});
        await account('admin', 6, {role: 'system_admin'});
        for (const who of ['member', 'manager', 'director', 'owner']) {
          const response = await s.rawCall(who, 'GET', url());
          assert.equal(response.headers.get('cache-control'), 'no-store');
          const data = ok(response);
          assert.deepEqual(data.person, {id: ids.member, name: '虚构member', dept: '虚构小组', title: '虚构业务岗'});
          assert.deepEqual(data.summary, {ownedCount: 0, collabCount: 0, doneCount: 0, checkinCount: 0, recognizedCount: 0});
          assert.deepEqual(data.months.map(item => item.month), ['2027-12','2028-01','2028-02','2028-03']);
          assert.equal(data.goals.length, 0);
        }
        for (const [who, expected] of [['anon',401], ['peer',403], ['admin',403]]) {
          assert.equal((await s.rawCall(who, 'GET', url())).status, expected);
        }
        assert.equal((await s.rawCall('admin', 'GET', url('2028-01', '2028-01', ids.admin))).status, 403);
        assert.equal((await s.rawCall('owner', 'GET', url('2028-01', '2028-01', 8888))).status, 404);
      }],
      ['仅接受有效自然月，允许单月与连续十二个月，拒绝反向、缺参、非法年月或超长区间', async () => {
        assert.equal((await results('member', '2028-01', '2028-01')).months.length, 1);
        assert.equal((await results('member', '2027-03', '2028-02')).months.length, 12);
        for (const pair of [['2028-01','2027-12'],['2027-03','2028-03'],['2028-00','2028-01'],['2028-01','2028-2'],['0000-12','0001-01'],['','2028-03']]) {
          assert.equal((await s.rawCall('owner', 'GET', url(...pair))).status, 400);
        }
        assert.equal((await s.rawCall('member', 'GET', '/api/people/' + ids.member + '/results')).status, 400);
      }],
      ['跨月目标去重，按完整同单位路径汇总每月净增，本人的父子项进展各自只计一次', async () => {
        root = await create('虚构交付', {memberIds: [ids.peer], target: 20, challengeLevel: 'stretch'});
        branch = await create('虚构负责路径', {parentId: root, startDate: '2027-12-01', endDate: '2028-01-31', target: 5});
        const driver = await create('虚构支撑', {parentId: root, alignMode: 'driver', ownerId: ids.peer});
        const nested = await create('虚构支撑孙项', {parentId: driver, ownerId: ids.peer});
        const different = await create('虚构异单位', {parentId: root, unit: '场', ownerId: ids.peer});
        await create('虚构无关目标', {ownerId: ids.peer});
        await record(nested, '2028-01-03', {value: 100}, 'peer');
        await record(different, '2028-01-03', {value: 200}, 'peer');
        await record(branch, '2027-12-09', {value: 3});
        await record(branch, '2028-01-10', {value: 2});
        await record(root, '2027-12-31', {value: 12});
        await record(root, '2028-01-01', {value: 6}, 'peer');
        reversal = await record(root, '2028-02-29', {value: -2.5, note: '虚构冲减'});
        await record(root, '2028-02-02', {note: '虚构纯留言'});
        await record(root, '2028-03-01', {confidence: 'medium'});
        const data = await results();
        assert.equal(data.goals.length, 2);
        assert.deepEqual(data.summary, {ownedCount: 2, collabCount: 0, doneCount: 2, checkinCount: 5, recognizedCount: 0});
        assert.deepEqual(data.months.map(item => item.checkinCount), [2, 1, 1, 1]);
        const item = get(data, root);
        assert.equal(item.role, 'owner');
        assert.equal(item.challengeLevel, 'stretch');
        assert.equal(item.value, 20.5);
        assert.equal(item.completion, 1.025);
        assert.equal(item.status, 'done');
        assert.equal(item.rangeValue, 17.5);
        assert.equal(item.myValue, 9.5);
        assert.equal(item.myValueRecords, 2);
        assert.equal(item.myRecords, 3);
        assert.equal(item.outsidePeriod.value, 3);
        assert.deepEqual(item.monthlyFacts.map(f => [f.value, f.records, f.myValue, f.myRecords]), [[12,1,12,1],[8,2,0,0],[-2.5,1,-2.5,1],[0,0,0,1]]);
        assert.equal(get(data, branch).monthlyFacts.length, 2);
        assert.deepEqual((await results('director')).goals, data.goals);
      }],
      ['区间外和目标周期外分列，单月无本人记录时不会把团队实绩写给本人', async () => {
        const data = await results('manager', '2028-01', '2028-01');
        const item = get(data, root);
        assert.equal(item.value, 20.5);
        assert.equal(item.rangeValue, 8);
        assert.equal(item.outsideRange.value, 9.5);
        assert.equal(item.outsidePeriod.value, 3);
        assert.equal(item.myRecords, 0);
        assert.equal(item.myValueRecords, 0);
        assert.equal(item.myValue, 0);
        assert.equal(data.summary.checkinCount, 1);
        await api('member', 'POST', '/api/checkins/' + reversal + '/void', {reason: '虚构核对'});
        assert.equal(get(await results(), root).rangeValue, 20);
        await api('member', 'POST', '/api/checkins/' + reversal + '/void', {restore: true});
        assert.equal(get(await results(), root).rangeValue, 17.5);
      }],
      ['协作确认、状态进展、无数字动作项与既有复盘状态分别披露，无自评正文或跨单位总额', async () => {
        collab = await create('虚构联合推进', {ownerId: ids.peer, memberIds: [ids.member], unit: '场'});
        action = await create('虚构自主行动', {kind: 'action', scope: 'personal', startDate: '2028-02-01'});
        progress = await record(collab, '2028-02-29', {value: 2.125});
        await record(collab, '2028-02-20', {value: 7}, 'peer');
        await api('peer', 'POST', '/api/checkins/' + progress + '/recognize', {note: '虚构认可'});
        await record(action, '2028-02-29', {signal: 'ok'});
        await api('member', 'POST', '/api/goals/' + action + '/done', {done: true});
        await api('member', 'PUT', '/api/reviews/' + ids.member, {period: '2028-02', selfNext: '虚构自评内容', version: 0});
        await api('manager', 'PUT', '/api/reviews/' + ids.member, {period: '2028-02', calibrationTier: 'meets', reviewerComment: '虚构主管评语', version: 1});
        const data = await results('director');
        assert.ok(!JSON.stringify(data).includes('虚构主管评语'));
        assert.ok(!JSON.stringify(data).includes('虚构自评内容'));
        const review = data.months.find(row => row.month === '2028-02').review;
        assert.ok(review.selfSubmittedAt && review.calibratedAt);
        assert.equal(review.calibrationTier, 'meets');
        assert.equal(data.summary.recognizedCount, 1);
        assert.equal(data.summary.collabCount, 1);
        assert.equal(data.summary.value, undefined);
        assert.equal(data.summary.completion, undefined);
        const task = get(data, action);
        assert.equal(task.kind, 'action');
        assert.equal(task.value, null);
        assert.equal(task.myValue, null);
        assert.equal(task.rangeValue, null);
        assert.equal(task.monthlyFacts[0].records, 1);
        assert.equal(task.status, 'done');
        const joint = get(data, collab);
        assert.equal(joint.role, 'collaborator');
        assert.equal(joint.ownerId, ids.peer);
        assert.equal(joint.value, 9.125);
        assert.equal(joint.myValue, 2.125);
        assert.equal(joint.recognizedCount, 1);
        assert.equal(joint.monthlyFacts.find(row => row.month === '2028-02').recognizedCount, 1);
      }],
      ['逐月复盘和个人成果按同一业务月统计有效进展与确认，保留整期完成度和已保存评语', async () => {
        await record(collab, '2028-03-02', {value: 5});
        await record(collab, '2028-03-05', {note: '虚构留言'});
        await record(collab, '2028-03-11', {signal: 'ok'});
        const data = await results('owner');
        for (const month of data.months) {
          const {summary, review} = await snapshot(month.month);
          assert.equal(summary.metrics.checkinCount, month.checkinCount, month.month);
          assert.equal(summary.metrics.recognizedCount, month.recognizedCount, month.month);
          const fact = get(data, collab).monthlyFacts.find(item => item.month === month.month);
          const entry = summary.collaborations.find(item => item.id === collab);
          assert.deepEqual([entry.checkins, entry.contributedValue, entry.recognizedCount], [fact.myRecords, fact.myValue, fact.recognizedCount]);
          assert.deepEqual(summary.recognitions.map(r => r.checkinId), month.month === '2028-02' ? [progress] : []);
          assert.equal(summary.stretchGoals.find(g => g.id === root).completion, 1.025);
          if (month.month === '2028-02') {
            assert.equal(review.selfNext, '虚构自评内容');
            assert.equal(review.reviewerComment, '虚构主管评语');
            assert.equal(summary.recognitions[0].note, '虚构认可');
          }
        }
      }],
      ['撤回已确认记录、退出协作及目标归档均即时移除，恢复后重新按权限统计', async () => {
        await api('member', 'POST', '/api/checkins/' + progress + '/void', {reason: '虚构修正'});
        assert.equal((await results()).summary.recognizedCount, 0);
        assert.equal((await snapshot('2028-02')).summary.recognitions.length, 0);
        await api('member', 'POST', '/api/goals/' + collab + '/join', {leave: true});
        assert.equal(get(await results('owner'), collab), undefined);
        assert.equal((await snapshot('2028-03')).summary.metrics.checkinCount, 1);
        const version = (await api('owner', 'GET', '/api/goals/' + root)).goal.version;
        await api('owner', 'POST', '/api/goals/' + root + '/archive', {version});
        assert.deepEqual((await results('manager')).goals.map(g => g.id), [action]);
        await api('owner', 'POST', '/api/goals/' + root + '/restore', {});
        assert.equal(get(await results(), root).value, 20.5);
      }],
      ['移除部门任命、调整汇报关系后原主管立即失权，目标用户旧会话失效', async () => {
        await api('owner', 'PUT', '/api/departments/' + department, {name: '虚构一级部门', managerId: null, version: 1});
        assert.equal((await s.rawCall('director', 'GET', url())).status, 403);
        assert.equal((await s.rawCall('manager', 'GET', url())).status, 200);
        const {version} = await s.database.one('SELECT version FROM users WHERE id=?', ids.member);
        await api('owner', 'PUT', '/api/users/' + ids.member, {managerId: null, version});
        assert.equal((await s.rawCall('manager', 'GET', url())).status, 403);
        assert.equal((await s.rawCall('member', 'GET', url())).status, 401);
        assert.equal((await s.rawCall('owner', 'GET', url())).status, 200);
      }]
    ]);
    assert.equal(s.serverErrors(), '');
  } finally {
    await s.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
