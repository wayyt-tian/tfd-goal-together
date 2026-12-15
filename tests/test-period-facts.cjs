'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, ok, run } = require('./test-helpers.cjs');

(async () => {
  const server = await startServer({ legacyFixtures: false, env: { GUOQI_TODAY: '2028-03-12', GUOQI_DUAL: '0' } });
  const request = async (...args) => ok(await server.rawCall(...args));
  const create = async (title, fields = {}) => (await request('owner', 'POST', '/api/goals', {
    title, kind: 'measure', unit: '件', target: 50, startDate: '2027-12-20', endDate: '2028-03-10', ...fields
  })).result.id;
  const detail = (id, who = 'owner', month = '2028-02') => request(who, 'GET', '/api/goals/' + id + '?month=' + month);
  const add = async (id, date, fields, who = 'owner') => (await request(who, 'POST', '/api/goals/' + id + '/checkins', { date, ...fields })).result.id;
  const expected = [
    { month: '2027-12', value: 15.0023, records: 2 },
    { month: '2028-01', value: 0, records: 0 },
    { month: '2028-02', value: -2.5, records: 1 },
    { month: '2028-03', value: 0, records: 0 }
  ];
  let root, share, memberId, reversal;
  try {
    await run('跨月目标的月度事实', [
      ['补记、跨年、闰日、空月与冲减按业务日分列，切换所选月不改变累计', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(server.dir, 'setup-token.json'))).token;
        const password = '虚构跨月验收密码2028';
        await request('owner', 'POST', '/api/setup', { setupToken, name: '虚构跨月负责人', phone: '13900009601', password });
        const phone = '13900009602';
        memberId = (await request('owner', 'POST', '/api/users', { name: '虚构跨月成员', phone })).result.id;
        const link = (await request('owner', 'POST', '/api/admin/users/' + memberId + '/activation', {})).result.path;
        const token = new URLSearchParams(link.split('?')[1]).get('token');
        await request('anon', 'POST', '/api/account/activate', { token, password });
        await request('member', 'POST', '/api/login', { phone, password });
        root = await create('虚构跨月目标', { scope: 'company' });
        share = await create('虚构跨月份额', { parentId: root, ownerId: memberId });
        await add(root, '2027-12-20', { value: 5.0023 });
        await add(share, '2027-12-31', { value: 10 }, 'member');
        reversal = await add(share, '2028-02-29', { value: -2.5, note: '虚构冲减' }, 'member');
        await add(share, '2028-01-15', { note: '虚构讨论' }, 'member');
        await add(root, '2028-01-16', { signal: 'ok' });
        for (const month of ['2027-12', '2028-01', '2028-02', '2028-03']) {
          const data = await detail(root, 'owner', month);
          assert.deepEqual(data.monthlyFacts, expected);
          assert.equal(data.monthlyFactsPartial, false);
          assert.deepEqual(data.outsidePeriod, { value: 0, records: 0 });
          assert.equal(data.goal.stat.value, 12.5023);
        }
      }],
      ['撤回、恢复、归档和恢复路径均重新计算，保留原流水', async () => {
        const url = '/api/checkins/' + reversal + '/void';
        await request('member', 'POST', url, { reason: '虚构核对' });
        assert.deepEqual((await detail(root)).monthlyFacts[2], { month: '2028-02', value: 0, records: 0 });
        await request('member', 'POST', url, { restore: true });
        assert.deepEqual((await detail(root)).monthlyFacts, expected);
        await request('owner', 'POST', '/api/goals/' + share + '/archive', { version: (await detail(share)).goal.version });
        assert.deepEqual((await detail(root)).monthlyFacts[0], { month: '2027-12', value: 5.0023, records: 1 });
        assert.equal((await server.rawCall('member', 'GET', '/api/goals/' + root)).status, 404);
        await request('owner', 'POST', '/api/goals/' + share + '/restore', {});
        assert.deepEqual((await detail(root)).monthlyFacts, expected);
      }],
      ['支撑路径和异单位路径下的同单位孙项不重复计入分月、总额或成员份额', async () => {
        for (const fields of [{ alignMode: 'driver' }, { unit: '人' }]) {
          const driver = await create('虚构支撑', { parentId: root, ...fields });
          const grandchild = await create('虚构孙项', { parentId: driver, ownerId: memberId });
          await add(grandchild, '2028-01-08', { value: 30 }, 'member');
          assert.equal((await detail(grandchild)).monthlyFacts[1].value, 30);
        }
        const data = await detail(root);
        assert.deepEqual(data.monthlyFacts, expected);
        assert.equal(data.goal.stat.value, 12.5023);
        const member = data.contributions.find(person => person.userId === memberId);
        assert.equal(member.value, 7.5);
        assert.equal(member.target, 50);
      }],
      ['子项超出上级起止日的记录单列，月度明细和上级整树累计可核对', async () => {
        const sibling = await create('虚构其他路径', { parentId: root, startDate: '2027-11-01', endDate: '2028-03-12' });
        await add(sibling, '2027-11-30', { value: 4 });
        await add(sibling, '2027-12-19', { value: 7 });
        await add(sibling, '2028-03-11', { value: 8 });
        await add(sibling, '2028-03-10', { value: 9 });
        const data = await detail(root);
        assert.deepEqual(data.monthlyFacts.at(-1), { month: '2028-03', value: 9, records: 1 });
        assert.deepEqual(data.outsidePeriod, { value: 19, records: 3 });
        assert.equal(data.monthlyFacts.reduce((sum, row) => sum + row.value, data.outsidePeriod.value), data.goal.stat.value);
        assert.equal((await server.rawCall('member', 'GET', '/api/goals/' + sibling)).status, 404);
      }],
      ['上下文只分列完整可见路径，不能从月度或周期外数据读取隐藏分支', async () => {
        const member = await detail(root, 'member');
        assert.equal(member.goal.context, true);
        assert.equal(member.monthlyFactsPartial, true);
        assert.deepEqual(member.monthlyFacts, (await detail(share, 'member')).monthlyFacts);
        assert.equal(member.monthlyFacts[0].value, 10);
        assert.equal(member.monthlyFacts[3].value, 0);
        assert.deepEqual(member.outsidePeriod, { value: 0, records: 0 });
        assert.equal(member.goal.stat.value, (await detail(root)).goal.stat.value);
      }],
      ['上月补记不覆盖本月求助，时钟回拨、撤回和恢复时仍按业务日和同日写入顺序取状态', async () => {
        const id = await create('虚构协同交付', { scope: 'company', endDate: '2028-03-31', memberIds: [memberId] });
        const latest = await add(id, '2028-03-12', { confidence: 'low', blocker: '虚构待协助', askUserId: memberId });
        await server.database.run("UPDATE checkins SET created_at=created_at+INTERVAL '1 hour' WHERE id=?", latest);
        await add(id, '2028-02-29', { confidence: 'high', value: 4 });
        const check = async (date, confidence, blocked) => {
          const { stat } = (await detail(id)).goal;
          assert.equal(stat.confidenceDate, date);
          assert.equal(stat.confidence, confidence);
          assert.equal(stat.blocked, blocked);
          assert.equal(stat.blocker, blocked ? '虚构待协助' : '');
          assert.equal(stat.askUserId, blocked ? memberId : null);
          assert.equal(stat.value, 4);
        };
        await check('2028-03-12', 'low', true);
        const url = '/api/checkins/' + latest + '/void';
        await request('owner', 'POST', url, { reason: '虚构核对' });
        await check('2028-02-29', 'high', false);
        await request('owner', 'POST', url, { restore: true });
        await check('2028-03-12', 'low', true);
        await add(id, '2028-03-12', { confidence: 'medium' }, 'member');
        await add(id, '2028-02-28', { confidence: 'low', blocker: '虚构上月卡点' });
        await check('2028-03-12', 'medium', false);
      }],
      ['行动项只统计进展笔数，排除纯留言，包含可见下级的有效状态与数字', async () => {
        const action = await create('虚构跨月行动', { kind: 'action', scope: 'company' });
        const task = await create('虚构下级任务', { parentId: action, ownerId: memberId });
        await add(action, '2028-01-01', { note: '虚构纯留言' });
        await add(action, '2028-01-02', { confidence: 'medium' });
        await add(task, '2028-01-03', { value: 1, signal: 'ok' }, 'member');
        const data = await detail(action);
        assert.deepEqual(data.monthlyFacts[1], { month: '2028-01', value: null, records: 2 });
        assert.deepEqual(data.outsidePeriod, { value: null, records: 0 });
        assert.deepEqual((await detail(action, 'member')).monthlyFacts[1], { month: '2028-01', value: null, records: 1 });
      }]
    ]);
    assert.equal(server.serverErrors(), '');
  } finally {
    await server.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
