'use strict';
// 真实接口与随机隔离测试空间：按目标周期筛选，先筛选再分页。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, ok, run } = require('./test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_TODAY: '2027-03-01', GUOQI_DUAL: '0' } });
  const call = server.rawCall;
  const password = '虚构月周期测试密码1234';
  const ids = {};
  const request = async (who, url) => ok(await call(who, 'GET', url));
  async function addPerson(key, name, phone) {
    ids[key] = ok(await call('owner', 'POST', '/api/users', { name, phone })).result.id;
    const issued = ok(await call('owner', 'POST', `/api/admin/users/${ids[key]}/activation`, {}));
    const token = new URLSearchParams(issued.result.path.split('?')[1]).get('token');
    ok(await call('anonymous', 'POST', '/api/account/activate', { token, password }));
    ok(await call(key, 'POST', '/api/login', { phone, password }));
  }
  async function addGoal(key, startDate, endDate, who = 'owner') {
    ids[key] = ok(await call(who, 'POST', '/api/goals', {
      scope: who === 'owner' ? 'company' : 'personal', kind: 'action', title: `虚构周期目标-${key}`, startDate, endDate
    })).result.id;
  }
  async function comment(key, goalKey, who = 'owner') {
    ok(await call(who, 'POST', `/api/goals/${ids[goalKey]}/checkins`, {
      id: key, note: `虚构进展-${key}`, date: '2027-03-01'
    }));
  }
  try {
    await run('目标月周期接口筛选', [
      ['真实协议初始化及跨月目标准备', async () => {
        await request('anonymous', '/api/session');
        const setupToken = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'))).token;
        ok(await call('owner', 'POST', '/api/setup', { setupToken, name: '虚构周期负责人', phone: '13900009701', password }));
        await addPerson('member', '虚构周期成员', '13900009702');
        await addPerson('other', '虚构无关成员', '13900009703');
        await addGoal('october', '2026-10-01', '2026-10-31');
        await addGoal('november', '2026-11-01', '2026-11-30');
        await addGoal('novemberLast', '2026-11-30', '2026-11-30');
        await addGoal('yearCross', '2026-12-20', '2027-01-10');
        await addGoal('leapDay', '2024-02-29', '2024-02-29');
        await addGoal('afterLeap', '2024-03-01', '2024-03-01');
        await addGoal('afterFebruary', '2023-03-01', '2023-03-01');
        await addGoal('private', '2026-11-01', '2026-11-30', 'member');
        await comment('month-october', 'october');
        await comment('month-november', 'november');
        await comment('month-november-last', 'novemberLast');
        await comment('month-year-cross', 'yearCross');
        await comment('month-leap-day', 'leapDay');
        await comment('month-after-leap', 'afterLeap');
        await comment('month-private', 'private', 'member');
      }],
      ['按目标周期而非进展日期或动态时间筛选，含月末、跨年及闰日', async () => {
        const events = await request('owner', '/api/events?month=2026-11&limit=100');
        const expected = new Set([ids.november, ids.novemberLast, ids.private]);
        assert.ok(events.items.length);
        assert.ok(events.items.every(event => expected.has(event.goalId)));
        assert.ok(events.items.some(event => event.refId === 'month-november'));
        const checkins = await request('owner', '/api/checkins?month=2026-11');
        assert.deepEqual(new Set(checkins.items.map(item => item.id)), new Set(['month-november', 'month-november-last']));
        assert.ok(checkins.items.every(item => item.date === '2027-03-01'), '补记日期不改变目标所属月份');
        for (const month of ['2026-12', '2027-01']) {
          assert.ok((await request('owner', `/api/events?month=${month}`)).items.every(event => event.goalId === ids.yearCross));
          assert.deepEqual((await request('owner', `/api/checkins?month=${month}`)).items.map(item => item.id), ['month-year-cross']);
        }
        assert.deepEqual((await request('owner', '/api/checkins?month=2024-02')).items.map(item => item.id), ['month-leap-day']);
        const leapEvents = (await request('owner', '/api/events?month=2024-02')).items;
        assert.ok(leapEvents.length);
        assert.ok(leapEvents.every(event => event.goalId === ids.leapDay && !event.at.startsWith('2024-02')), '动态在其他月份发生也应按目标周期展示');
        assert.equal((await request('owner', '/api/events?month=2023-02')).items.length, 0, '平年二月不能溢出到三月');
        assert.deepEqual(await request('owner', '/api/events?month=2025-05'), { items: [], next: null });
        assert.deepEqual(await request('owner', '/api/checkins?month=2025-05'), { items: [], next: null });
      }],
      ['权限和原有筛选可组合，不带月份继续返回所有周期', async () => {
        const member = await request('member', '/api/events?month=2026-11');
        assert.ok(member.items.length);
        assert.ok(member.items.every(event => event.goalId === ids.private));
        assert.deepEqual(await request('other', '/api/events?month=2026-11'), { items: [], next: null });
        assert.deepEqual(await request('other', '/api/checkins?month=2026-11'), { items: [], next: null });
        assert.equal((await call('other', 'GET', `/api/events?month=2026-11&goal=${ids.private}`)).status, 404);
        assert.ok((await request('owner', '/api/events?month=2026-11&filter=new')).items.every(event => event.type === 'goal.created'));
        assert.ok((await request('owner', '/api/events?limit=100')).items.some(event => event.goalId === ids.october));
        assert.ok((await request('owner', '/api/checkins')).items.some(item => item.goalId === ids.october));
        assert.deepEqual((await request('member', '/api/checkins?month=2026-11')).items.map(item => item.id), ['month-private']);
      }],
      ['动态先按月筛选再分页，游标不会跳过匹配项', async () => {
        const expected = (await request('owner', '/api/events?month=2026-11&limit=100')).items.map(event => event.seq);
        const actual = [];
        let before = null;
        do {
          const page = await request('owner', `/api/events?month=2026-11&limit=2${before ? `&before=${before}` : ''}`);
          assert.ok(page.items.every(event => [ids.november, ids.novemberLast, ids.private].includes(event.goalId)));
          actual.push(...page.items.map(event => event.seq));
          before = page.next;
          assert.ok(actual.length <= expected.length);
        } while (before);
        assert.deepEqual(actual, expected);
      }],
      ['进展先按月筛选再分页，其他月份的新记录不会挤占当前页', async () => {
        for (let i = 0; i < 31; i++) await comment(`month-page-nov-${i}`, 'november');
        for (let i = 0; i < 31; i++) await comment(`month-page-oct-${i}`, 'october');
        const first = await request('owner', '/api/checkins?month=2026-11');
        assert.equal(first.items.length, 30);
        assert.ok(first.items.every(item => [ids.november, ids.novemberLast].includes(item.goalId)));
        const second = await request('owner', '/api/checkins?month=2026-11&before=' + encodeURIComponent(first.next));
        assert.equal(second.items.length, 3);
        assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 33);
        assert.equal((await request('owner', '/api/checkins?month=2026-11&before=' + encodeURIComponent(second.next))).items.length, 0);
      }],
      ['目标详情按月展示成员与挂靠目标，完整汇总及权限保持一致', async () => {
        const root = ok(await call('owner', 'POST', '/api/goals', {
          scope: 'company', kind: 'measure', title: '虚构跨月公司方向', unit: '件', target: 100,
          startDate: '2026-10-01', endDate: '2026-11-30'
        })).result.id;
        const children = [];
        for (const [month, who, value] of [['10', 'member', 5], ['11', 'other', 7]]) {
          const id = ok(await call('owner', 'POST', '/api/goals', {
            parentId: root, kind: 'measure', title: `虚构${month}月拆解`, unit: '件', target: 20,
            startDate: `2026-${month}-01`, endDate: `2026-${month}-${month === '10' ? '31' : '30'}`, ownerId: ids[who]
          })).result.id;
          children.push(id);
          ok(await call(who, 'POST', `/api/goals/${id}/checkins`, { value, date: `2026-${month}-20`, note: '虚构月度贡献' }));
        }
        const aligned = [];
        for (const month of ['10', '11']) aligned.push(ok(await call('member', 'POST', '/api/goals', {
          scope: 'personal', kind: 'action', title: `虚构${month}月自主支持`, alignId: root,
          startDate: `2026-${month}-01`, endDate: `2026-${month}-20`
        })).result.id);
        const all = await request('owner', `/api/goals/${root}`);
        const november = await request('owner', `/api/goals/${root}?month=2026-11`);
        assert.equal(all.goal.stat.value, 12);
        assert.deepEqual(november.goal, all.goal, '月份不能改变目标本身的完整汇总与权限');
        assert.deepEqual(new Set(all.contributions.map(row => row.userId)), new Set([ids.member, ids.other]));
        assert.deepEqual(november.contributions.map(row => [row.userId, row.value, row.target]), [[ids.other, 7, 20]]);
        assert.deepEqual(new Set(all.aligned), new Set(aligned));
        assert.deepEqual(november.aligned, [aligned[1]]);
        const member = await request('member', `/api/goals/${root}?month=2026-11`);
        assert.deepEqual(member.contributions, [], '不能透露不可见分支的成员贡献');
        assert.equal(member.hiddenLeaves, 1);
        assert.equal(member.goal.stat.value, 12);
        assert.equal((await call('member', 'GET', `/api/goals/${children[1]}?month=2026-11`)).status, 404);
        assert.equal((await call('owner', 'GET', `/api/goals/${root}?month=2026-13`)).status, 400);
      }],
      ['月份参数严格校验，空值及错误格式均返回400', async () => {
        for (const month of ['', '0000-01', '2026-00', '2026-13', '2026-1', '26-11', '2026-11-01', '2026-11 ', '2026-11 OR 1=1', 'null']) {
          for (const endpoint of ['events', 'checkins']) {
            const result = await call('owner', 'GET', `/api/${endpoint}?month=${encodeURIComponent(month)}`);
            assert.equal(result.status, 400, `${endpoint} 应拒绝月份 ${JSON.stringify(month)}`);
          }
        }
        assert.equal((await call('other', 'GET', '/api/events?month=bad')).status, 400, '无可见目标时仍校验参数');
        for (const month of ['0001-01', '0099-02', '9999-12']) {
          assert.equal((await call('owner', 'GET', `/api/events?month=${month}`)).status, 200);
        }
      }]
    ]);
    assert.equal(server.serverErrors(), '');
  } finally {
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
