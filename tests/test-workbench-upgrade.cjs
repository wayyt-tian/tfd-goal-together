'use strict';
// 30～120 人工作台升级改造验收测试：覆盖 P0 战略对齐与双轨信心、P1 智能提及与聚焦流、P2 协作确认/周期成果快照/按需移交。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, ok, run } = require('./test-helpers.cjs');

(async () => {
  const s = await startServer({ legacyFixtures: false, env: { GUOQI_TODAY: '2026-12-20' } });
  const call = (who, method, url, body, headers) => s.rawCall(who, method, url, body, headers);
  const password = '虚构升级验收密码1234';
  const ids = {};
  let deptA, deptB, northStar, rollupChild, driverMeasureChild, driverActionChild, doneGoal;

  const issue = async id => new URLSearchParams(ok(await call('owner', 'POST', `/api/admin/users/${id}/activation`, {})).result.path.split('?')[1]).get('token');
  async function createActiveUser(key, body, phone) {
    const id = ok(await call('owner', 'POST', '/api/users', { ...body, phone })).result.id;
    ids[key] = id;
    const token = await issue(id);
    ok(await call('__anon', 'POST', '/api/account/activate', { token, password }));
    ok(await call(key, 'POST', '/api/login', { phone, password }));
    return id;
  }

  try {
    await run('工作台升级改造（P0/P1/P2）接口与权限契约', [
      ['初始化组织与多角色账号（负责人/主管/一线/协作者/平级/系统管理员）', async () => {
        const setupToken = JSON.parse(fs.readFileSync(path.join(s.dir, 'setup-token.json'), 'utf8')).token;
        ok(await call('owner', 'POST', '/api/setup', {
          name: '虚构总负责人',
          phone: '13900008801',
          password,
          setupToken
        }));
        deptA = ok(await call('owner', 'POST', '/api/departments', { name: '内容电商事业部' })).result.id;
        deptB = ok(await call('owner', 'POST', '/api/departments', { name: '平台技术部' })).result.id;
        await createActiveUser('lead', { name: '虚构业务主管', title: '直播负责人', departmentId: deptA, managerId: 1 }, '13900008802');
        await createActiveUser('ic', { name: '虚构一线骨干', title: '主播运营', departmentId: deptA, managerId: ids.lead }, '13900008803');
        await createActiveUser('collab', { name: '虚构技术拍档', title: '算法工程师', departmentId: deptB, managerId: 1 }, '13900008804');
        await createActiveUser('peer', { name: '虚构平级同事', title: '内容策划', departmentId: deptA, managerId: ids.lead }, '13900008805');
        await createActiveUser('sysadmin', { name: '虚构系统管理员', title: 'IT管理员', role: 'system_admin' }, '13900008806');
        ok(await call('owner', 'PUT', '/api/settings', { openness: 'open' }));
      }],

      ['P0-1 & P0-3：同单位汇总（rollup）与异构先导驱动（driver）、护栏要求与挑战突破属性', async () => {
        northStar = ok(await call('owner', 'POST', '/api/goals', {
          scope: 'company',
          kind: 'measure',
          title: '12月全域成交额',
          unit: '万元',
          target: 1000,
          guardrail: '退货率不超过 12%，支付投产比不低于 2.2',
          challengeLevel: 'stretch',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          ownerId: 1,
          orgIds: [deptA]
        })).result.id;

        rollupChild = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'measure',
          title: '自播间成交额',
          unit: '万元',
          target: 600,
          alignMode: 'rollup',
          guardrail: '单场场均停留不低于 55 秒',
          challengeLevel: 'committed',
          ownerId: ids.ic,
          memberIds: [ids.collab]
        })).result.id;
        await s.database.run('UPDATE goals SET created_at=? WHERE id=?', '2026-12-01T02:00:00.000Z', rollupChild);

        // 异构单位目标若强行传 rollup 应被拒绝
        assert.equal((await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'measure',
          title: '高潜达人种草视频产出',
          unit: '条',
          target: 50,
          alignMode: 'rollup',
          ownerId: ids.ic
        })).status, 400);

        // 不传 alignMode 时，跨单位子目标自动推导为 driver
        driverMeasureChild = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'measure',
          title: '高潜达人种草视频产出',
          unit: '条',
          target: 50,
          challengeLevel: 'stretch',
          ownerId: ids.ic
        })).result.id;

        driverActionChild = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'action',
          title: '大促智能选品看板上线',
          ownerId: ids.collab
        })).result.id;

        ok(await call('ic', 'POST', `/api/goals/${rollupChild}/checkins`, { value: 120, note: '首周自播成交', date: '2026-12-15' }));
        ok(await call('ic', 'POST', `/api/goals/${driverMeasureChild}/checkins`, { value: 40, note: '种草视频上线 40 条', date: '2026-12-18' }));
        ok(await call('collab', 'POST', `/api/goals/${driverActionChild}/done`, { done: true, note: '看板已上线' }));

        const rootDetail = ok(await call('owner', 'GET', `/api/goals/${northStar}`)).goal;
        assert.equal(rootDetail.guardrail, '退货率不超过 12%，支付投产比不低于 2.2');
        assert.equal(rootDetail.challengeLevel, 'stretch');
        // 仅同单位 rollup 子目标计入 value 与 assigned，异构子目标独立计入 driverCount / driverCompletion
        assert.equal(rootDetail.stat.value, 120);
        assert.equal(rootDetail.stat.assigned, 600);
        assert.equal(rootDetail.stat.gap, 400);
        assert.equal(rootDetail.stat.driverCount, 2);
        // (40/50 + 1.0) / 2 = 0.9
        assert.equal(rootDetail.stat.driverCompletion, 0.9);
      }],

      ['P0-2：线性时间进度 + 负责人周度信心双轨状态校准与阻塞求援通知', async () => {
        // 2026-12-20 已过 3 天创建观察期，时间已过 20/31 ≈ 64.5%，rollupChild 完成 120/600 = 20%，线性系统状态为 risk
        let g = ok(await call('ic', 'GET', `/api/goals/${rollupChild}`)).goal;
        assert.equal(g.stat.systemStatus, 'risk');
        assert.equal(g.stat.status, 'risk');

        // 蓄水期负责人标注“有把握”（high），在有效期内校准综合状态为 ok，但保留 systemStatus 供参考
        ok(await call('ic', 'POST', `/api/goals/${rollupChild}/checkins`, {
          confidence: 'high',
          note: '双十二年终专场货盘已锁，下周集中爆发',
          date: '2026-12-20'
        }));
        g = ok(await call('ic', 'GET', `/api/goals/${rollupChild}`)).goal;
        assert.equal(g.stat.systemStatus, 'risk');
        assert.equal(g.stat.confidence, 'high');
        assert.equal(g.stat.status, 'ok');

        // 披露阻塞求援（low + blocker + askUserId），立即转为 risk + blocked，并向协助人与上级发送通知
        ok(await call('ic', 'POST', `/api/goals/${rollupChild}/checkins`, {
          confidence: 'low',
          blocker: '爆款赠品库存告急，需协调供应链加急调拨',
          askUserId: ids.collab,
          note: '急需同步库存接口',
          date: '2026-12-20'
        }));
        g = ok(await call('ic', 'GET', `/api/goals/${rollupChild}`)).goal;
        assert.equal(g.stat.status, 'risk');
        assert.equal(g.stat.blocked, true);
        assert.equal(g.stat.blocker, '爆款赠品库存告急，需协调供应链加急调拨');
        assert.equal(g.stat.askUserId, ids.collab);

        const collabNotifs = ok(await call('collab', 'GET', '/api/notifications')).items;
        assert.ok(collabNotifs.some(n => n.kind === 'help_request' && n.goalId === rollupChild));

        const focusEvents = ok(await call('peer', 'GET', '/api/events?filter=focus&month=2026-12')).items;
        assert.ok(focusEvents.some(e => e.goalId === rollupChild && e.data?.blocker));
      }],

      ['P1-3：@提及候选列表智能分组置顶且保持严密字段契约', async () => {
        const candidates = ok(await call('ic', 'GET', `/api/goals/${rollupChild}/mention-candidates`)).items;
        assert.ok(candidates.length >= 3);
        for (const item of candidates) {
          assert.equal(Object.keys(item).sort().join(','), 'dept,id,name');
        }
        // 协作者（collab）与上级目标负责人（owner）属于目标相关，应排在最前
        const topTwoIds = candidates.slice(0, 2).map(x => x.id);
        assert.ok(topTwoIds.includes(1) && topTwoIds.includes(ids.collab));
      }],

      ['P2-1：协作贡献确认与受控权限「周期成果快照」隐私边界', async () => {
        const collabCheckin = ok(await call('collab', 'POST', `/api/goals/${rollupChild}/checkins`, {
          id: 'c-collab-001',
          value: 60,
          note: '上线实时连麦推荐流，带来新增成交 60 万',
          date: '2026-12-20'
        })).result.id;

        // 协作者本人无管理权返回 403，平级无关同事也返回 403
        assert.equal((await call('collab', 'POST', `/api/checkins/${collabCheckin}/recognize`, {})).status, 403);
        assert.equal((await call('peer', 'POST', `/api/checkins/${collabCheckin}/recognize`, {})).status, 403);

        // 目标负责人（ic）确认协作贡献
        const rec = ok(await call('ic', 'POST', `/api/checkins/${collabCheckin}/recognize`, { note: '算法流量扶持效果显著' })).result;
        assert.equal(rec.recognizedBy, ids.ic);

        const collabNotifs = ok(await call('collab', 'GET', '/api/notifications')).items;
        assert.ok(collabNotifs.some(n => n.kind === 'recognition' && n.goalId === rollupChild));

        // 权限边界：平级同事与系统管理员均不可查看他人的周期成果快照（403）
        assert.equal((await call('peer', 'GET', `/api/reviews/${ids.ic}?month=2026-12`)).status, 403);
        assert.equal((await call('sysadmin', 'GET', `/api/reviews/${ids.ic}?month=2026-12`)).status, 403);
        assert.equal((await call('sysadmin', 'GET', `/api/reviews/${ids.sysadmin}?month=2026-12`)).status, 403);

        // 协作者本人查看自己的周期成果快照，能看到被确认的协作贡献
        const collabSnap = ok(await call('collab', 'GET', `/api/reviews/${ids.collab}?month=2026-12`));
        assert.equal(collabSnap.summary.metrics.recognizedCount, 1);
        assert.equal(collabSnap.summary.recognitions[0].checkinId, 'c-collab-001');

        // 一线成员填写三问自评，不能越权写校准档位
        assert.equal((await call('ic', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12',
          calibrationTier: 'exceeds'
        })).status, 403);

        const afterSelf = ok(await call('ic', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12',
          version: 0,
          selfBreakthrough: '完成自播货盘升级与种草视频矩阵搭建',
          selfCollaboration: '联合平台技术部落地智能选品看板',
          selfNext: '优化大促蓄水期赠品备货安全阈值'
        })).result;
        assert.equal(afterSelf.review.selfBreakthrough, '完成自播货盘升级与种草视频矩阵搭建');
        assert.equal(afterSelf.summary.metrics.committedCount, 1);
        assert.equal(afterSelf.summary.metrics.stretchCount, 1);

        // 直属上级（lead）不能代改下属自评，但可以提交校准档位与辅导评语
        assert.equal((await call('lead', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12',
          selfBreakthrough: '篡改自评'
        })).status, 403);

        const afterCal = ok(await call('lead', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12',
          version: afterSelf.review.version,
          calibrationTier: 'exceeds',
          reviewerComment: '挑战突破目标推进扎实，风险披露及时主动。'
        })).result;
        assert.equal(afterCal.review.calibrationTier, 'exceeds');
        assert.equal(afterCal.review.reviewerId, ids.lead);
      }],

      ['批量拆分与独立新建遵守相同的总额/支撑校验', async () => {
        const beforeCount = (await s.database.one('SELECT COUNT(*) AS n FROM goals')).n;
        const beforeSeq = ok(await call('owner', 'GET', '/api/bootstrap')).data.seq;
        for (const item of [
          { ownerId: ids.peer, kind: 'measure', unit: '条', target: 10, alignMode: 'rollup', title: '不应汇总的异单位目标' },
          { ownerId: ids.peer, kind: 'action', alignMode: 'rollup', title: '不应汇总的动作' }
        ]) {
          assert.equal((await call('owner', 'POST', `/api/goals/${northStar}/split`, { items: [item] })).status, 400);
        }
        assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM goals')).n, beforeCount);
        assert.equal(ok(await call('owner', 'GET', '/api/bootstrap')).data.seq, beforeSeq);
        const created = ok(await call('owner', 'POST', `/api/goals/${northStar}/split`, { items: [
          { ownerId: ids.peer, kind: 'measure', unit: '条', target: 10, alignMode: 'driver', title: '合法的异单位支撑目标' }
        ] })).result.ids[0];
        assert.equal(ok(await call('peer', 'GET', `/api/goals/${created}`)).goal.alignMode, 'driver');
      }],

      ['协作贡献仅确认有效的协作者进展，纯评论和负责人条目拒绝且不写通知', async () => {
        const comment = ok(await call('peer', 'POST', `/api/goals/${rollupChild}/checkins`, { id: 'c-peer-comment-guard', note: '虚构普通评论，不作为协作进展' })).result.id;
        const ownerEntry = ok(await call('ic', 'POST', `/api/goals/${rollupChild}/checkins`, { id: 'c-owner-entry-guard', value: 1, note: '虚构负责人进展' })).result.id;
        const beforeSeq = ok(await call('owner', 'GET', '/api/bootstrap')).data.seq;
        const beforeRecognitions = await s.database.many('SELECT * FROM checkin_recognitions ORDER BY checkin_id');
        const beforeNotices = await s.database.many('SELECT * FROM notifications ORDER BY id');
        for (const id of [comment, ownerEntry]) {
          assert.equal((await call('owner', 'POST', `/api/checkins/${id}/recognize`, { note: '不得确认此类条目' })).status, 400);
        }
        assert.deepEqual(await s.database.many('SELECT * FROM checkin_recognitions ORDER BY checkin_id'), beforeRecognitions);
        assert.deepEqual(await s.database.many('SELECT * FROM notifications ORDER BY id'), beforeNotices);
        assert.equal(ok(await call('owner', 'GET', '/api/bootstrap')).data.seq, beforeSeq);
      }],

      ['周期复盘保存推进游标，只向授权人返回无正文的更新标识', async () => {
        const beforeSeq = ok(await call('lead', 'GET', '/api/bootstrap')).data.seq;
        const snapshot = ok(await call('ic', 'GET', `/api/reviews/${ids.ic}?month=2026-12`));
        const privateText = '虚构复盘私密内容，不应进入任何增量正文';
        const saved = ok(await call('ic', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12', version: snapshot.review.version, selfNext: privateText
        })).result;
        const afterSeq = ok(await call('ic', 'GET', '/api/bootstrap')).data.seq;
        assert.ok(afterSeq > beforeSeq);
        const stored = await s.database.one("SELECT payload FROM events WHERE type='review.saved' AND seq>? ORDER BY seq DESC LIMIT 1", beforeSeq);
        assert.deepEqual(JSON.parse(stored.payload), { targetId: ids.ic, period: '2026-12', version: saved.review.version });
        for (const who of ['owner', 'lead', 'ic']) {
          const delta = ok(await call(who, 'GET', `/api/delta?since=${beforeSeq}`));
          assert.deepEqual(delta.reviewUpdates, [{ userId: ids.ic, period: '2026-12', version: saved.review.version }]);
          assert.equal(delta.reload, false);
          assert.ok(!JSON.stringify(delta).includes(privateText));
          assert.ok(!delta.events.some(event => event.type === 'review.saved'));
          assert.ok(!ok(await call(who, 'GET', '/api/events?limit=100')).items.some(event => event.type === 'review.saved'));
        }
        for (const who of ['peer', 'collab', 'sysadmin']) {
          const delta = ok(await call(who, 'GET', `/api/delta?since=${beforeSeq}`));
          assert.deepEqual(delta.reviewUpdates, []);
          assert.ok(!JSON.stringify(delta).includes(privateText));
        }
        assert.deepEqual(ok(await call('ic', 'GET', `/api/delta?since=${afterSeq}`)).reviewUpdates, []);
        assert.equal(ok(await call('lead', 'GET', `/api/reviews/${ids.ic}?month=2026-12`)).review.selfNext, privateText);
      }],

      ['复盘版本必填，首建和已有记录的并发请求均拒绝覆盖', async () => {
        const version = ok(await call('ic', 'GET', `/api/reviews/${ids.ic}?month=2026-12`)).review.version;
        const before = await s.database.many('SELECT * FROM period_reviews ORDER BY id');
        const beforeSeq = ok(await call('ic', 'GET', '/api/bootstrap')).data.seq;
        for (const candidate of [undefined, null, '0', -1, 1.5]) {
          assert.equal((await call('ic', 'PUT', `/api/reviews/${ids.ic}`, {
            period: '2026-12', ...(candidate === undefined ? {} : { version: candidate }), selfNext: '不允许覆盖'
          })).status, 400);
        }
        assert.equal((await call('ic', 'PUT', `/api/reviews/${ids.ic}`, { period: '2026-12', version: 0, selfNext: '过期版本' })).status, 409);
        assert.deepEqual(await s.database.many('SELECT * FROM period_reviews ORDER BY id'), before);
        assert.equal(ok(await call('ic', 'GET', '/api/bootstrap')).data.seq, beforeSeq);
        const first = await Promise.all(['首建甲', '首建乙'].map(selfNext => call('collab', 'PUT', `/api/reviews/${ids.collab}`, {
          period: '2026-12', version: 0, selfNext
        })));
        assert.deepEqual(first.map(response => response.status).sort(), [200, 409]);
        assert.equal((await s.database.one('SELECT COUNT(*) AS n FROM period_reviews WHERE user_id=? AND period=?', ids.collab, '2026-12')).n, 1);
        assert.equal(ok(await call('collab', 'GET', `/api/reviews/${ids.collab}?month=2026-12`)).review.selfNext, first.find(response => response.status === 200).json.result.review.selfNext);
        const updates = await Promise.all(['更新甲', '更新乙'].map(selfNext => call('ic', 'PUT', `/api/reviews/${ids.ic}`, {
          period: '2026-12', version, selfNext
        })));
        assert.deepEqual(updates.map(response => response.status).sort(), [200, 409]);
        const current = ok(await call('ic', 'GET', `/api/reviews/${ids.ic}?month=2026-12`)).review;
        assert.equal(current.version, version + 1);
        assert.equal(current.selfNext, updates.find(response => response.status === 200).json.result.review.selfNext);
      }],

      ['复盘增量不被动态首50条截断，按成员和月份合并为最新版本', async () => {
        const beforeSeq = ok(await call('owner', 'GET', '/api/bootstrap')).data.seq;
        for (let version = 0; version < 55; version++) {
          ok(await call('ic', 'PUT', `/api/reviews/${ids.ic}`, { period: '2026-11', version, selfNext: '虚构批量复盘-' + version }));
        }
        ok(await call('ic', 'PUT', `/api/reviews/${ids.ic}`, { period: '2026-10', version: 0, selfNext: '虚构历史复盘' }));
        const delta = ok(await call('lead', 'GET', `/api/delta?since=${beforeSeq}`));
        assert.equal(delta.reload, false);
        assert.deepEqual(delta.reviewUpdates, [
          { userId: ids.ic, period: '2026-11', version: 55 },
          { userId: ids.ic, period: '2026-10', version: 1 }
        ]);
        assert.deepEqual(delta.events, []);
        assert.ok(!JSON.stringify(delta).includes('虚构批量复盘'));
        assert.deepEqual(ok(await call('peer', 'GET', `/api/delta?since=${beforeSeq}`)).reviewUpdates, []);
      }],

      ['P2-2：按需移交在途目标并保留已完成目标的历史归属', async () => {
        doneGoal = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'action',
          title: '双十二前期复盘文档沉淀',
          ownerId: ids.ic
        })).result.id;
        ok(await call('ic', 'POST', `/api/goals/${doneGoal}/done`, { done: true }));

        assert.equal((await call('sysadmin', 'GET', `/api/admin/users/${ids.ic}/open-goals`)).status, 403);
        const openInfo = ok(await call('owner', 'GET', `/api/admin/users/${ids.ic}/open-goals`));
        assert.equal(openInfo.openGoals.length, 2);
        assert.equal(openInfo.doneCount, 1);

        // 仅移交未完成的在途目标（onlyOpen: true），已完成目标仍归属原负责人 ic
        const handed = ok(await call('owner', 'POST', `/api/admin/users/${ids.ic}/handover`, {
          toId: ids.peer,
          onlyOpen: true
        })).result;
        assert.equal(handed.count, 2);
        assert.equal(ok(await call('owner', 'GET', `/api/goals/${rollupChild}`)).goal.ownerId, ids.peer);
        assert.equal(ok(await call('owner', 'GET', `/api/goals/${driverMeasureChild}`)).goal.ownerId, ids.peer);
        assert.equal(ok(await call('owner', 'GET', `/api/goals/${doneGoal}`)).goal.ownerId, ids.ic);
      }],

      ['目标所属上级路径调整：同层归入、双端汇总重算、子树范围继承、环路与6层上限防护', async () => {
        const shortVideoGoal = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'measure',
          title: '自制短带',
          unit: '万元',
          target: 300,
          alignMode: 'rollup',
          ownerId: ids.lead
        })).result.id;

        const assetInfraGoal = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'action',
          title: '858、9923完成素材基建',
          ownerId: ids.peer
        })).result.id;

        const rootBefore = ok(await call('owner', 'GET', `/api/goals/${northStar}`)).goal;
        const videoBefore = ok(await call('owner', 'GET', `/api/goals/${shortVideoGoal}`)).goal;
        assert.equal(videoBefore.stat.childCount, 0);
        assert.equal(videoBefore.stat.driverCount, 0);

        const assetVer = ok(await call('owner', 'GET', `/api/goals/${assetInfraGoal}`)).goal.version;
        // 非分配人/非上级的普通执行人或无关协作者无权擅自挪动组织拆解路径
        assert.equal((await call('peer', 'PATCH', `/api/goals/${assetInfraGoal}`, {
          version: assetVer,
          parentId: shortVideoGoal
        })).status, 403);
        assert.equal((await call('collab', 'PATCH', `/api/goals/${assetInfraGoal}`, {
          version: assetVer,
          parentId: shortVideoGoal
        })).status, 403);

        // 环路防护：不能移入自身或自身下级
        const rootVer = rootBefore.version;
        assert.equal((await call('owner', 'PATCH', `/api/goals/${northStar}`, {
          version: rootVer,
          parentId: shortVideoGoal
        })).status, 400);
        assert.equal((await call('owner', 'PATCH', `/api/goals/${shortVideoGoal}`, {
          version: videoBefore.version,
          parentId: shortVideoGoal
        })).status, 400);

        // 直属上级（lead）将误挂在顶层的「858、9923完成素材基建」归入同层「自制短带」下
        const beforeMoveSeq = ok(await call('owner', 'GET', '/api/bootstrap')).data.seq;
        ok(await call('lead', 'PATCH', `/api/goals/${assetInfraGoal}`, {
          version: assetVer,
          parentId: shortVideoGoal
        }));

        const movedAsset = ok(await call('owner', 'GET', `/api/goals/${assetInfraGoal}`)).goal;
        const rootAfter = ok(await call('owner', 'GET', `/api/goals/${northStar}`)).goal;
        const videoAfter = ok(await call('owner', 'GET', `/api/goals/${shortVideoGoal}`)).goal;
        assert.equal(movedAsset.parentId, shortVideoGoal);
        assert.equal(movedAsset.alignMode, 'driver');
        assert.equal(rootAfter.stat.driverCount, rootBefore.stat.driverCount - 1);
        assert.equal(videoAfter.stat.childCount, 1);
        assert.equal(videoAfter.stat.driverCount, 1);

        // 增量同步同时覆盖旧父级、新父级与被移动目标，并生成带前后路径标题的动态
        const delta = ok(await call('owner', 'GET', `/api/delta?since=${beforeMoveSeq}`));
        const changedIds = new Set(delta.goals.map(g => g.id));
        assert.ok(changedIds.has(assetInfraGoal) && changedIds.has(northStar) && changedIds.has(shortVideoGoal));
        const moveEv = delta.events.find(e => e.type === 'goal.updated' && e.goalId === assetInfraGoal);
        assert.ok(moveEv);
        assert.equal(moveEv.data.fromParentTitle, '12月全域成交额');
        assert.equal(moveEv.data.toParentTitle, '自制短带');

        // 同单位量化子目标跨父级迁移：旧父级扣减份额与数值，新父级累加并在跨越100%时触发达成事件
        const subMeasure = ok(await call('owner', 'POST', '/api/goals', {
          parentId: northStar,
          kind: 'measure',
          title: '爆款单品短带专场',
          unit: '万元',
          target: 300,
          alignMode: 'rollup',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          ownerId: ids.peer
        })).result.id;
        ok(await call('peer', 'POST', `/api/goals/${subMeasure}/checkins`, { value: 300, note: '专场爆发达成', date: '2026-12-20' }));
        const subMeasureVer = ok(await call('owner', 'GET', `/api/goals/${subMeasure}`)).goal.version;
        ok(await call('owner', 'PATCH', `/api/goals/${subMeasure}`, {
          version: subMeasureVer,
          parentId: shortVideoGoal,
          alignMode: 'rollup'
        }));
        const videoDone = ok(await call('owner', 'GET', `/api/goals/${shortVideoGoal}`)).goal;
        assert.equal(videoDone.stat.assigned, 300);
        assert.equal(videoDone.stat.value, 300);
        assert.equal(videoDone.stat.status, 'done');

        // 自主目标（含下级子树与 alignId）归入公司目标下时，自动清除挂靠并将整棵子树切换为 company 范围
        const personalRoot = ok(await call('lead', 'POST', '/api/goals', {
          scope: 'personal',
          kind: 'action',
          title: '虚构自主测款实验',
          alignId: northStar,
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          ownerId: ids.lead
        })).result.id;
        const personalLeaf = ok(await call('lead', 'POST', '/api/goals', {
          parentId: personalRoot,
          kind: 'action',
          title: '虚构自主子步骤',
          ownerId: ids.lead
        })).result.id;
        const pRootGoal = ok(await call('lead', 'GET', `/api/goals/${personalRoot}`)).goal;
        ok(await call('lead', 'PATCH', `/api/goals/${personalRoot}`, {
          version: pRootGoal.version,
          parentId: shortVideoGoal
        }));
        const pRootAfter = ok(await call('lead', 'GET', `/api/goals/${personalRoot}`)).goal;
        const pLeafAfter = ok(await call('lead', 'GET', `/api/goals/${personalLeaf}`)).goal;
        assert.equal(pRootAfter.scope, 'company');
        assert.equal(pRootAfter.alignId, null);
        assert.equal(pLeafAfter.scope, 'company');

        // 6 层深度上限防护：personalRoot 含子目标共 2 层，不可挂到第 5 层目标下面（5 + 2 = 7 > 6）
        const l3 = ok(await call('owner', 'POST', '/api/goals', { parentId: shortVideoGoal, kind: 'action', title: '层级3', ownerId: 1 })).result.id;
        const l4 = ok(await call('owner', 'POST', '/api/goals', { parentId: l3, kind: 'action', title: '层级4', ownerId: 1 })).result.id;
        const l5 = ok(await call('owner', 'POST', '/api/goals', { parentId: l4, kind: 'action', title: '层级5', ownerId: 1 })).result.id;
        assert.equal((await call('owner', 'PATCH', `/api/goals/${personalRoot}`, {
          version: pRootAfter.version,
          parentId: l5
        })).status, 400);
      }]
    ]);
    assert.equal(s.serverErrors(), '');
  } finally {
    await s.stop();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
