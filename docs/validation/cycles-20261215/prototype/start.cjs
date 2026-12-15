'use strict';

const assert = require('node:assert/strict');
const {startServer, ok} = require('../../../../tests/test-helpers.cjs');

async function populate(server) {
  const post = async (path, body) => ok(await server.rawCall('owner', 'POST', '/api/' + path, body));
  const get = async path => ok(await server.rawCall('owner', 'GET', '/api/' + path));
  const {data} = await post('demo/login', {userId: 1});
  assert.ok(data.demo);
  assert.equal(data.today, '2026-12-15');
  const person = name => data.people.find(p => p.name === name).id;
  const create = async (id, title, target, owner, extra) => (await post('goals', {
    scope:'company', id, title, kind:'measure', unit:'条', target, ownerId:person(owner),
    startDate:'2026-11-15', endDate:'2027-01-31', ...extra
  })).result.id;
  const parentId = await create('demo-crossmonth', '春节上新 · 商品短视频交付', 120, '林远舟', {
    guardrail:'成片通过品牌审核后计入，返工不重复统计。', memberIds:[person('周以宁')]
  });
  const studio = await create('demo-studio-video', '产品实拍', 75, '周以宁', {parentId,memberIds:[1]});
  const design = await create('demo-design-video', '创意混剪', 45, '何一帆', {parentId,memberIds:[1]});
  await create('demo-plan-action', '确定春节档选题和拍摄排期', null, '陈默', {parentId,kind:'action',endDate:'2026-12-25'});
  for (const [id, date, value] of [[studio,'2026-11-26',13],[design,'2026-11-30',7],[studio,'2026-12-05',19],[design,'2026-12-13',8]]) {
    await post('goals/' + id + '/checkins', {id:'demo-' + date + '-entry', date, value});
  }
  const detail = await get('goals/' + parentId);
  assert.equal(detail.goal.stat.value,47);
  assert.deepEqual(detail.monthlyFacts.map(row => row.value),[20,27,0]);
  const lead = person('周以宁');
  const asLead = async (method, path, body) => ok(await server.rawCall('lead', method, '/api/' + path, body));
  await asLead('POST', 'demo/login', {userId:lead});
  const october = await create('demo-october','秋季新品 · 审核通过的成片',32,'周以宁',{startDate:'2026-10-01',endDate:'2026-10-31'});
  const november = (await post('goals/' + october + '/reuse', {
    month:'2026-11',requestId:'demo-november',items:[{id:october,version:1,title:'双十一 · 审核通过的成片',target:36,ownerId:lead,memberIds:[]}]
  })).result.id;
  await asLead('POST','goals/' + october + '/checkins',{date:'2026-10-31',value:29});
  await asLead('POST','goals/' + november + '/checkins',{date:'2026-11-29',value:37});
  const joint = await create('demo-joint-campaign','直播间联动 · 交付演示片',12,'林远舟',{
    startDate:'2026-11-01',endDate:'2026-11-30',memberIds:[lead]
  });
  await post('goals/' + joint + '/checkins',{date:'2026-11-12',value:5});
  const recorded = await asLead('POST','goals/' + joint + '/checkins',{date:'2026-11-21',value:7,note:'完成 7 条直播间演示片的终审与交付。'});
  await post('checkins/' + recorded.result.id + '/recognize',{note:'素材已被直播间采用。'});
  await asLead('PUT','reviews/' + lead,{period:'2026-11',version:0,selfBreakthrough:'比上月多交付 8 条合格成片。',selfCollaboration:'和直播团队联合交付，其中 7 条由我跟进。'});
  await asLead('POST','logout',{});
  await server.rawCall('owner','PUT','/api/reviews/' + lead,{period:'2026-11',version:1,calibrationTier:'meets',reviewerComment:'十一月的交付超过了计划。下期继续核对一次过审率。'}).then(result => ok(result));
  const results = await get('people/' + lead + '/results?from=2026-10&to=2026-12');
  assert.equal(results.goals.find(g => g.id === joint).myValue,7);
  assert.equal(results.goals.find(g => g.id === joint).value,12);
  console.log('个人跨周期成果', server.origin + '/#/p/' + lead + '/results?from=2026-10&to=2026-12');
  if (!process.argv.includes('--manual')) {
    const root = data.goals.find(g => g.id === 'demo-gmv');
    const tree = [root];
    for (const node of tree) tree.push(...data.goals.filter(g => g.parentId === node.id));
    const items = tree.map(({id,version,title,target,ownerId,memberIds}) => ({
      id,version,ownerId,memberIds,
      title:id === root.id ? '一月支付 GMV' : title,
      target:id === root.id ? 1150 : title === '自营渠道成交额' ? 600 : target
    }));
    const {result} = await post('goals/' + root.id + '/reuse', {requestId:'demo-january', month:'2027-01', items});
    const plan = await get('goals/' + result.id);
    assert.equal(result.count,35);
    assert.equal(plan.goal.stat.value,0);
    assert.equal(plan.goal.stat.assigned,1150);
    assert.equal(plan.relatedCycles[0].id,root.id);
    console.log('关联周期', server.origin + '/#/g/' + result.id + '/path?month=2027-01');
  }
  await post('logout', {});
  console.log('跨年目标',server.origin + '/#/g/' + parentId + '/path?month=2026-12');
  console.log('暂无目标',server.origin + '/#/team?month=2026-12&filter=none');
  console.log('上月来源',server.origin + '/#/g/demo-gmv/path?month=2026-12');
}

(async () => {
  const server = await startServer({legacyFixtures:false, env:{GUOQI_DEMO:'1',GUOQI_DUAL:'0',GUOQI_TODAY:'2026-12-15'}});
  try {
    await populate(server);
    if (process.argv.includes('--check')) return;
    console.log('本地虚构演示已就绪，选择公司负责人体验。按 Ctrl+C 结束。');
    await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    await server.stop();
  }
})().catch(error => {console.error(error.message);process.exitCode=1;});
