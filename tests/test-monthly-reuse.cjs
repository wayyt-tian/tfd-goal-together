'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {startServer, ok, run} = require('./test-helpers.cjs');

(async () => {
  const s = await startServer({legacyFixtures: false, env: {GUOQI_TODAY: '2027-12-20'}});
  const db = s.database;
  const call = s.rawCall;
  const api = async (...args) => ok(await call(...args));
  const create = async (data, who = 'owner') => (await api(who, 'POST', '/api/goals', {
    title: '虚构冬季计划', startDate: '2027-11-15', endDate: '2027-12-25', kind: 'action', ...data
  })).result.id;
  const detail = (id, who = 'owner') => api(who, 'GET', '/api/goals/' + id);
  const item = async (id, overrides = {}) => {
    const {goal: {title, version, target, ownerId, memberIds}} = await detail(id);
    return {id, title, version, target, ownerId, memberIds, ...overrides};
  };
  const reuse = (root, body, who = 'owner', headers) => call(who, 'POST', '/api/goals/' + root + '/reuse', body, headers);
  const counts = () => db.one(`SELECT (SELECT COUNT(*) FROM goals) AS goals,
    (SELECT COUNT(*) FROM goal_members) AS members, (SELECT COUNT(*) FROM goal_monthly_reuses) AS copies,
    (SELECT value FROM event_clock) AS seq`);
  let lead, worker, peer, admin, former, department, company, child, leaf, plan, february, personal;

  try {
    await run('按月复用目标树与跨期权限', [
      ['准备独立虚构组织、跨月目标与历史流水', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(s.dir, 'setup-token.json'))).token;
        const password = '虚构月度复用密码1215';
        await api('owner', 'POST', '/api/setup', {name: '虚构公司负责人', phone: '13900007301', password, setupToken});
        async function account(key, name, suffix, extra = {}) {
          const phone = '1390000730' + suffix;
          const id = (await api('owner', 'POST', '/api/users', {phone, name, ...extra})).result.id;
          const link = (await api('owner', 'POST', '/api/admin/users/' + id + '/activation', {})).result.path;
          const token = new URLSearchParams(link.split('?')[1]).get('token');
          await api('anon', 'POST', '/api/account/activate', {token, password});
          await api(key, 'POST', '/api/login', {phone, password});
          return id;
        }
        lead = await account('lead', '虚构主管', 2);
        worker = await account('worker', '虚构成员', 3, {managerId: lead});
        peer = await account('peer', '虚构同事', 4);
        admin = await account('admin', '虚构系统管理员', 5, {role: 'system_admin'});
        former = await account('former', '虚构离职同事', 6);
        department = (await api('owner', 'POST', '/api/departments', {name: '虚构内容组'})).result.id;
        company = await create({
          scope: 'company', title: '虚构公司原计划', ownerId: lead, memberIds: [admin], orgIds: [department],
          kind: 'measure', unit: '条', target: 100, note: '虚构描述', guardrail: '虚构约束', challengeLevel: 'stretch'
        });
        child = await create({parentId: company, kind: 'measure', target: 80, ownerId: worker, memberIds: [lead]});
        leaf = await create({parentId: child, ownerId: worker, title: '虚构新年素材'});
        await create({parentId: company, title: '虚构略过分支'});
        await api('worker', 'POST', '/api/goals/' + child + '/checkins', {value: 30, confidence: 'low', blocker: '虚构阻塞'});
        await api('worker', 'POST', '/api/goals/' + leaf + '/done', {done: true});
        personal = await create({title: '虚构自主原计划', ownerId: lead, alignId: company}, 'lead');
        plan = {requestId: 'monthly-first', month: '2028-02', items: [
          await item(leaf), await item(company, {title: '虚构闰月计划', ownerId: worker, target: 200, memberIds: []}),
          await item(child, {target: 90, memberIds: [lead, worker]})
        ]};
      }],
      ['公司根仅限公司负责人，拒绝不可见来源、跨树、断层、过期版本与不合法月份', async () => {
        const before = await counts();
        for (const [who, expected] of [['lead',403], ['admin',403], ['peer',404]]) {
          assert.equal((await reuse(company, plan, who)).status, expected);
        }
        const [action, root, branch] = plan.items;
        for (const target of [undefined, null, true, '1', {}, -1, 1e13]) {
          assert.equal((await reuse(company, {...plan, items: [{...root, target}]})).status, 400);
        }
        for (const [patch, expected] of [
          [{month: ''},400], [{month: null},400], [{month: undefined},400],
          [{month: '2027-12'},400], [{month: '2028-13'},400], [{requestId: ''},400],
          [{items: [root, action]},400], [{items: [root, root]},400], [{items: [branch]},400],
          [{items: [root, await item(personal)]},400], [{items: [root, {...branch, version: 0}]},409],
          [{items: [root, {...branch, target: -1}]},400], [{items: [root, {...branch, ownerId: 9999}]},400],
          [{items: [root, {...branch, title: ' '}]},400], [{items: [root, branch, {...action, target: 9}]},400]
        ]) assert.equal((await reuse(company, {...plan, ...patch})).status, expected);
        assert.equal((await reuse(child, plan)).status, 400);
        assert.deepEqual(await counts(), before);
      }],
      ['并发重试只生成一棵树，整树归入闰月，调整人员和数字，旧流水与目标逐字段保持', async () => {
        const before = await counts();
        const oldRows = () => db.many('SELECT * FROM goals WHERE id=ANY(?::text[]) ORDER BY id', [company, child, leaf]);
        const history = await oldRows();
        const checkins = await db.many('SELECT * FROM checkins');
        const requests = await Promise.all([1,2].map(() => reuse(company, plan, 'owner', {'X-Since': String(before.seq)})));
        const results = requests.map(r => ok(r).result);
        assert.equal(results[0].id, results[1].id);
        assert.equal(results.filter(r => r.duplicate).length, 1);
        february = results[0].id;
        assert.equal(results[0].count, 3);
        assert.deepEqual(await counts(), {goals: before.goals + 3, members: before.members + 1, copies: 1, seq: before.seq + 1});
        assert.deepEqual(await oldRows(), history);
        assert.deepEqual(await db.many('SELECT * FROM checkins'), checkins);
        const {goals, events} = requests[0].json.delta;
        assert.equal(events.length, 1);
        assert.equal(events[0].type, 'goal.created');
        assert.equal(events[0].goalId, february);
        assert.equal(events[0].data.reused, true);
        assert.deepEqual(events[0].data.myPlanIds, []);
        assert.ok(!JSON.stringify(events).includes(company));
        assert.equal(goals.length, 3);
        const root = goals.find(g => g.id === february);
        const branch = goals.find(g => g.parentId === february);
        const action = goals.find(g => g.parentId === branch.id);
        assert.equal(root.parentId, null);
        assert.equal(root.title, '虚构闰月计划');
        assert.equal(root.target, 200);
        assert.equal(root.ownerId, worker);
        assert.equal(root.note, '虚构描述');
        assert.equal(root.guardrail, '虚构约束');
        assert.equal(root.challengeLevel, 'stretch');
        assert.deepEqual(root.orgIds, [department]);
        assert.equal(root.stat.assigned, 90);
        assert.equal(root.stat.value, 0);
        assert.deepEqual(branch.memberIds, [lead]);
        assert.equal(branch.stat.value, 0);
        assert.equal(branch.stat.blocked, false);
        assert.equal(action.alignMode, 'driver');
        assert.equal(action.stat.completion, 0);
        for (const g of goals) {
          assert.equal(g.startDate, '2028-02-01');
          assert.equal(g.endDate, '2028-02-29');
          assert.equal(g.doneAt, null);
          assert.equal(g.version, 1);
          assert.equal(g.stat.updates, 0);
          assert.equal(g.scope, 'company');
        }
        assert.deepEqual((await detail(branch.id)).relatedCycles, []);
        assert.deepEqual((await detail(february)).relatedCycles, [{
          id: company, title: '虚构公司原计划', targetMonth: null, startDate: '2027-11-15', endDate: '2027-12-25',
          target: 100, unit: '条', kind: 'measure', value: 30, completion: 0.3
        }]);
        assert.deepEqual((await detail(company, 'admin')).relatedCycles, []);
      }],
      ['同请求不同内容与同系列同月冲突整笔回滚，跨三期可双向追溯且实时过滤归档', async () => {
        const before = await counts();
        assert.equal((await reuse(company, {...plan, month: '2028-03'})).status, 409);
        assert.equal((await reuse(company, {...plan, requestId: 'duplicate-month'})).status, 409);
        assert.deepEqual(await counts(), before);
        const march = ok(await reuse(february, {
          requestId: 'copy-third', month: '2028-03', items: [await item(february, {title: '虚构三月计划'})]
        })).result.id;
        assert.equal((await reuse(company, {...plan, month: '2028-03', requestId: 'another-copy'})).status, 409);
        assert.deepEqual((await detail(company)).relatedCycles.map(g => g.id), [march, february]);
        assert.deepEqual((await detail(march)).relatedCycles.map(g => g.id), [february, company]);
        await api('owner', 'POST', '/api/goals/' + march + '/archive', {version: 1});
        assert.deepEqual((await detail(company)).relatedCycles.map(g => g.id), [february]);
      }],
      ['同系列多来源并发创建同月计划只成功一次，不留下落单节点', async () => {
        const before = await counts();
        const month = '2028-09';
        const copy = {month, requestId: 'parallel-from-next', items: [await item(february)]};
        const results = await Promise.all([reuse(february, copy), reuse(company, {...plan, month, requestId: 'parallel-from-old'})]);
        assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
        const winner = ok(results.find(r => r.status === 200)).result;
        const after = await counts();
        assert.equal(after.goals - before.goals, winner.count);
        assert.equal(after.copies - before.copies, 1);
        assert.equal(after.seq - before.seq, 1);
      }],
      ['新子目标负责人在线接收推送与祖先路径，隐藏兄弟的编号、内容不会出现在增量中', async () => {
        const top = await create({title: '虚构新路径'});
        const visible = await create({parentId: top, title: '虚构公开子项'});
        const secret = await create({parentId: top, title: '虚构私有子项'});
        const request = {
          requestId: 'live-delivery', month: '2028-01',
          items: [await item(top), await item(visible, {ownerId: peer}), await item(secret)]
        };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        try {
          const response = await fetch(s.origin + '/api/stream', {
            headers: {Cookie: s.jar.peer.cookie}, signal: controller.signal
          });
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let data = '';
          async function receive(pattern) {
            while (!pattern.test(data)) {
              const {value, done} = await reader.read();
              assert.equal(done, false);
              data += decoder.decode(value);
            }
          }
          await receive(/event: hello\ndata: .*\n/);
          const since = Number(data.match(/"seq":(\d+)/)[1]);
          const copy = ok(await reuse(top, request, 'owner', {'X-Since': String(since)}));
          const privateGoal = copy.delta.goals.find(g => g.title === '虚构私有子项');
          assert.ok(privateGoal);
          await receive(new RegExp('event: seq\\ndata: .*"seq":' + copy.result.seq + '}'));
          const delta = await api('peer', 'GET', '/api/delta?since=' + since);
          assert.deepEqual(delta.goals.map(g => g.title).sort(), ['虚构新路径','虚构公开子项'].sort());
          assert.equal(delta.goals.find(g => g.context).hiddenChildren, 1);
          assert.equal(delta.goals.find(g => g.ownerId === peer).parentId, copy.result.id);
          assert.equal(delta.events.length, 1);
          assert.equal(delta.events[0].goalId, copy.result.id);
          assert.deepEqual(delta.events[0].data.myPlanIds, [delta.goals.find(g => g.ownerId === peer).id]);
          assert.deepEqual(delta.removed, []);
          for (const hidden of [top, secret, visible, privateGoal.title, privateGoal.id]) {
            assert.ok(!JSON.stringify(delta).includes(hidden));
          }
          const outsider = await api('admin', 'GET', '/api/delta?since=' + since);
          assert.deepEqual(outsider.goals, []);
          assert.deepEqual(outsider.events, []);
          assert.deepEqual(outsider.removed, []);
        } finally {
          controller.abort();
          clearTimeout(timer);
        }
      }],
      ['复用只产生一条根动态，负责人和协作者按当前权限在我的及关注中看到各自的子项', async () => {
        const top = await create({title: '虚构管理计划'});
        const first = await create({parentId: top, title: '虚构成员任务'});
        const second = await create({parentId: top, title: '虚构协同任务'});
        const hidden = await create({parentId: top, title: '虚构独立任务'});
        const body = {requestId: 'my-assigned-plans', month: '2028-11', items: [
          await item(top), await item(first, {ownerId: worker}), await item(second, {ownerId: peer, memberIds: [worker]}), await item(hidden)
        ]};
        const since = (await counts()).seq;
        const {result, delta} = ok(await reuse(top, body, 'owner', {'X-Since': String(since)}));
        const assigned = delta.goals.find(g => g.ownerId === worker);
        const shared = delta.goals.find(g => g.ownerId === peer);
        const privateId = delta.goals.find(g => g.title === '虚构独立任务').id;
        assert.equal(delta.events.length, 1);
        assert.deepEqual(delta.events[0].data.myPlanIds, [result.id, privateId]);
        const payload = JSON.parse((await db.one('SELECT payload FROM events WHERE seq=?', result.seq)).payload);
        assert.equal(payload.reused, true);
        assert.equal(payload.myPlanIds, undefined);
        const events = async (who, filter) => (await api(who, 'GET', '/api/events?month=2028-11&event=' + result.seq + '&filter=' + filter)).items;
        for (const filter of ['mine', 'focus']) {
          const mine = await events('worker', filter);
          assert.equal(mine.length, 1);
          assert.equal(mine[0].goalId, result.id);
          assert.deepEqual(mine[0].data.myPlanIds.sort(), [assigned.id, shared.id].sort());
          assert.ok(!JSON.stringify(mine).includes(privateId));
          assert.deepEqual((await events('peer', filter))[0].data.myPlanIds, [shared.id]);
          assert.deepEqual(await events('lead', filter), []);
          assert.deepEqual(await events('admin', filter), []);
        }
        assert.deepEqual((await events('lead', 'all'))[0].data.myPlanIds, []);
        const normal = (await api('owner', 'GET', '/api/events?goal=' + top)).items.find(e => e.type === 'goal.created');
        assert.equal(normal.data.reused, undefined);
        assert.equal(normal.data.myPlanIds, undefined);
        await api('owner', 'PATCH', '/api/goals/' + shared.id, {version: shared.version, memberIds: []});
        assert.deepEqual((await events('worker', 'mine'))[0].data.myPlanIds, [assigned.id]);
        await api('owner', 'POST', '/api/goals/' + assigned.id + '/archive', {version: assigned.version});
        assert.deepEqual(await events('worker', 'focus'), []);
        assert.deepEqual(await events('worker', 'all'), []);
      }],
      ['自主目标限制负责人范围，自动挂靠同期可见目标，受邀同事看不到原计划和无权访问的挂靠', async () => {
        const original = await item(personal, {memberIds: [peer], title: '虚构二月自主计划'});
        const body = {requestId: 'personal-copy', month: '2028-02', items: [original]};
        assert.equal((await reuse(personal, {...body, items: [{...original, ownerId: peer}]}, 'lead')).status, 403);
        const {id} = ok(await reuse(personal, body, 'lead')).result;
        assert.equal((await detail(id, 'lead')).goal.alignId, february);
        const hidden = await detail(id, 'peer');
        assert.deepEqual(hidden.relatedCycles, []);
        assert.equal(hidden.goal.alignId, null);
        for (const secret of [personal, company, february, '虚构自主原计划']) assert.ok(!JSON.stringify(hidden).includes(secret));
        assert.equal((await reuse(id, {...body, items: [await item(id)], month: '2028-04'}, 'peer')).status, 403);
        await api('owner', 'PATCH', '/api/goals/' + id, {version: 1, ownerId: peer, memberIds: []});
        assert.equal((await reuse(personal, body, 'lead')).status, 404);
        assert.deepEqual((await detail(personal, 'lead')).relatedCycles, []);
        const newRoot = ok(await reuse(personal, {...body, requestId: 'copy-no-alignment', month: '2028-05'}, 'lead')).result.id;
        assert.equal((await detail(newRoot)).goal.alignId, null);
      }],
      ['隐藏的挂靠对象不会经编辑动态或增量外泄，普通改名不清空既有挂靠', async () => {
        const id = await create({title: '虚构挂靠演练', memberIds: [peer], alignId: company});
        const before = await counts();
        await api('owner', 'PATCH', '/api/goals/' + id, {version: 1, alignId: february});
        const hidden = await api('peer', 'GET', '/api/delta?since=' + before.seq);
        assert.equal(hidden.goals[0].alignId, null);
        assert.deepEqual(hidden.removed, []);
        for (const secret of [company, february]) assert.ok(!JSON.stringify(hidden).includes(secret));
        const eventsFor = async who => (await api(who, 'GET', '/api/events?goal=' + id)).items.find(e => e.type === 'goal.updated');
        assert.deepEqual((await eventsFor('owner')).data.changes.alignId, [company, february]);
        assert.equal((await eventsFor('peer')).data.changes.alignId, undefined);
        await api('owner', 'PATCH', '/api/goals/' + id, {version: 2, ownerId: peer, memberIds: []});
        await api('peer', 'PATCH', '/api/goals/' + id, {version: 3, title: '虚构更名'});
        assert.equal((await detail(id)).goal.alignId, february);
        assert.equal((await detail(id, 'peer')).goal.alignId, null);
      }],
      ['停用成员需替换或移除，排除已归档分支，不能在无拆解权限的新父级下继续分配', async () => {
        const source = await create({ownerId: lead, memberIds: [former]});
        const branch = await create({parentId: source, ownerId: former});
        const nested = await create({parentId: branch, ownerId: peer});
        const oldBranch = await create({parentId: source, ownerId: peer});
        await api('owner', 'POST', '/api/goals/' + oldBranch + '/archive', {version: 1});
        const version = (await db.one('SELECT version FROM users WHERE id=?', former)).version;
        await api('owner', 'DELETE', '/api/users/' + former, {version});
        const body = {requestId: 'former-team', month: '2028-04', items: [await item(source), await item(branch)]};
        const post = () => reuse(source, body, 'lead');
        assert.equal((await post()).status, 400);
        body.items[0].memberIds = [];
        assert.equal((await post()).status, 400);
        body.items[0].ownerId = worker;
        body.items[1].ownerId = peer;
        body.items.push(await item(nested));
        assert.equal((await post()).status, 403);
        body.items[1].memberIds = [lead];
        body.items.push({id: oldBranch, version: 1});
        assert.equal((await post()).status, 404);
        body.items.pop();
        assert.equal(ok(await post()).result.count, 3);
      }],
      ['调整后保留创建月份，实际周期重叠时安全提示，归档保留原创建月份但不占用调整月份', async () => {
        const root = await create({ownerId: worker});
        const payload = {requestId: 'dates-first', month: '2028-01', items: [await item(root, {ownerId: peer})]};
        const next = ok(await reuse(root, payload)).result.id;
        await api('owner', 'PATCH', '/api/goals/' + next, {
          title: '虚构不可见的改期计划', version: 1, startDate: '2028-02-25', endDate: '2028-03-01'
        });
        const [related] = (await detail(root)).relatedCycles;
        assert.equal(related.targetMonth, '2028-01');
        assert.equal(related.startDate, '2028-02-25');
        assert.deepEqual((await detail(root, 'worker')).relatedCycles, []);
        const request = month => reuse(root, {requestId: 'dates-' + month, month, items: [{...payload.items[0], ownerId: worker}]}, 'worker');
        const before = await counts();
        for (const month of ['2028-01', '2028-02', '2028-03']) {
          const conflict = await request(month);
          assert.equal(conflict.status, 409);
          assert.match(conflict.json.error, /关联周期.*归档/);
          assert.ok(!conflict.text.includes(next));
          assert.ok(!conflict.text.includes(related.title));
        }
        assert.deepEqual(await counts(), before);
        await api('owner', 'POST', '/api/goals/' + next + '/archive', {version: 2});
        assert.equal((await request('2028-01')).status, 409);
        assert.equal((await request('2028-03')).status, 200);
      }],
      ['超过 80 项可完整复用，超过请求体上限时返回 413 并且不留新目标', async () => {
        const source = await create({title: '虚构多人计划'});
        const items = [await item(source)];
        for (let i = 0; i < 82; i++) {
          const id = await create({parentId: source, title: '虚构协作任务' + i});
          items.push(await item(id, {title: '虚构协作任务' + i + '星'.repeat(48)}));
        }
        const body = {requestId: 'large-tree', month: '2028-06', items};
        const before = await counts();
        assert.equal((await reuse(source, {...body, excess: '大'.repeat(340000)})).status, 413);
        assert.deepEqual(await counts(), before);
        const copy = ok(await reuse(source, body)).result;
        assert.equal(copy.count, items.length);
        assert.equal((await detail(copy.id)).goal.stat.childCount, 82);
      }]
    ]);
    assert.equal(s.serverErrors(), '');
  } finally {
    await s.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
