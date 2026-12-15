'use strict';
const crypto = require('node:crypto');

function monthlyReuse({
  db, requireCondition, now, userById, model, descendants, visibility, teamOf, canSee, canEditCore,
  canAddChild, normalizeGoalInput, selectedMonthRange, goalInMonth, currentSeq, emitCreated, touch
}) {
  async function seriesId(id) {
    return (await db.one('SELECT series_id FROM goal_monthly_reuses WHERE goal_id=?', id))?.series_id || id;
  }

  const cycleConflict = '该月份已有相关计划，请检查关联周期，或到归档中查看并恢复。';
  async function seriesMonths(id) {
    const rows = await db.many(`WITH series AS (
      SELECT COALESCE((SELECT series_id FROM goal_monthly_reuses WHERE goal_id=?), ?) AS id
    ) SELECT id, NULL AS target_month FROM series UNION ALL
      SELECT goal_id AS id, target_month FROM goal_monthly_reuses JOIN series ON series_id=series.id`, id, id);
    return new Map(rows.map(row => [row.id, row.target_month]));
  }

  async function relatedCycles(user, goal) {
    if (goal.parent_id) return [];
    const m = model();
    const months = await seriesMonths(goal.id);
    return [...months.keys()].map(id => m.goals.get(id))
      .filter(node => node && node.id !== goal.id && !node.parent_id && canSee(user, node))
      .sort((a, b) => b.start_date.localeCompare(a.start_date))
      .map(node => {
        const {value, completion} = m.stats.get(node.id);
        return {
          id: node.id, title: node.title, startDate: node.start_date, endDate: node.end_date,
          targetMonth: months.get(node.id), target: node.target, unit: node.unit, kind: node.kind, value, completion
        };
      });
  }

  async function alignedCompanyGoal(user, root, ownerId, month, range) {
    const m = model();
    const original = m.goals.get(root.align_id);
    if (!original || original.scope !== 'company' || !canSee(user, original)) return null;
    let candidate = original;
    if (!goalInMonth(original, range)) {
      const row = await db.one('SELECT goal_id FROM goal_monthly_reuses WHERE series_id=? AND target_month=?', await seriesId(original.id), month);
      candidate = m.goals.get(row?.goal_id);
    }
    return candidate?.scope === 'company' && goalInMonth(candidate, range) && canSee(user, candidate) && canSee(userById(ownerId), candidate)
      ? candidate.id : null;
  }

  async function saveTree(user, nodes) {
    const at = now();
    const columns = 'id,parent_id,scope,kind,title,note,unit,target,align_mode,guardrail,challenge_level,start_date,end_date,owner_id,org_ids,align_id,sort';
    await db.run(`INSERT INTO goals(${columns},created_by,created_at,updated_at)
      SELECT ${columns},?,?,? FROM jsonb_populate_recordset(NULL::goals,?::jsonb)`, user.id, at, at, JSON.stringify(nodes));
    const memberships = nodes.flatMap(node => node.members.map(id => ({goal_id:node.id, user_id:id})));
    if (memberships.length) {
      await db.run(`INSERT INTO goal_members(goal_id,user_id,added_by,added_at)
        SELECT goal_id,user_id,?,? FROM jsonb_to_recordset(?::jsonb) AS members(goal_id text,user_id integer)`, user.id, at, JSON.stringify(memberships));
    }
  }

  async function reuseGoal(user, goalId, body) {
    const m = model();
    const root = m.goals.get(goalId);
    requireCondition(root && canSee(user, root), '目标不存在。', 404);
    requireCondition(!root.parent_id, '请从最上层目标复用计划。');
    requireCondition(visibility(user).visible.get(goalId) === 'own' && canEditCore(user, root, m), '你没有权限复用这个目标。', 403);
    const {requestId, month, items} = body || {};
    requireCondition(typeof requestId === 'string' && /^[a-z0-9-]{8,64}$/i.test(requestId), '请使用有效的复用请求编号。');
    requireCondition(typeof month === 'string', '请选择复用月份。');
    const range = selectedMonthRange(month);
    requireCondition(Array.isArray(items) && items.length, '请选择要复用的目标。');
    const selected = new Map();
    for (const item of items) {
      const node = m.goals.get(item?.id);
      requireCondition(node && canSee(user, node), '所选目标不存在或无法查看。', 404);
      requireCondition(!selected.has(node.id), '请勿重复选择同一目标。');
      const {id, version, title, ownerId, target, memberIds} = item;
      selected.set(id, {id, version, title, ownerId, target, memberIds});
    }
    requireCondition(selected.has(root.id), '请保留最上层目标。');
    const sorted = [...selected.values()].sort((a, b) => a.id.localeCompare(b.id));
    const requestHash = crypto.createHash('sha256').update(JSON.stringify([goalId, month, sorted])).digest('hex');
    const prior = await db.one('SELECT goal_id,request_hash,node_count FROM goal_monthly_reuses WHERE actor_id=? AND request_id=?', user.id, requestId);
    if (prior) {
      requireCondition(prior.request_hash === requestHash, '本次复用请求已经处理，内容有变化时请重新发起。', 409);
      requireCondition(canSee(user, m.goals.get(prior.goal_id)), '已生成的目标不存在或无法查看。', 404);
      return {id: prior.goal_id, count: prior.node_count, month, seq: currentSeq(), duplicate: true};
    }
    requireCondition(range[0] > root.end_date, '请选择原目标结束月份之后的月份。');
    const source = [root, ...descendants(m, root)].filter(node => selected.has(node.id));
    requireCondition(source.length === selected.size, '只能复用同一棵树上的目标。');
    const months = await seriesMonths(root.id);
    let series;
    for (const [id, targetMonth] of months) {
      if (targetMonth === null) series = id;
      const related = m.goals.get(id);
      const overlaps = related && !related.parent_id && !related.archived_at && goalInMonth(related, range);
      requireCondition(targetMonth !== month && !overlaps, cycleConflict, 409);
    }
    const planned = new Map();
    const nextModel = {goals: new Map()};
    let rootInput;
    for (const node of source) {
      const item = selected.get(node.id);
      requireCondition(item.version === node.version, '原目标刚刚被更新过，请载入最新内容后重新确认。', 409);
      const parent = planned.get(node.parent_id);
      if (node !== root) {
        requireCondition(parent, '请一并选择所选目标的上级。');
        requireCondition(canAddChild(user, parent, nextModel), '你没有权限在新的上级目标下继续拆解，请调整负责人或协作者。', 403);
      }
      const {title, ownerId, target, memberIds} = item;
      requireCondition(typeof title === 'string' && title.trim().length <= 60, '请填写不超过 60 个字的目标名称。');
      requireCondition(Number.isSafeInteger(ownerId) && Array.isArray(memberIds) && memberIds.every(Number.isSafeInteger), '请确认负责人和协作者。');
      requireCondition(node.kind === 'measure' || target == null, '做完就行的目标不能填写数字。');
      const input = normalizeGoalInput(user, {
        scope: root.scope, kind: node.kind, title, note: node.note, unit: node.unit, target,
        ownerId, memberIds, orgIds: node.orgIds, startDate: range[0], endDate: range[1],
        guardrail: node.guardrail, challengeLevel: node.challenge_level,
        alignMode: node.align_mode === 'driver' ? 'driver' : undefined
      }, null, parent, m);
      if (node === root) {
        if (root.scope === 'personal') {
          requireCondition(user.role === 'owner' || ownerId === user.id || teamOf(user.id).team.has(ownerId), '只能为自己或团队成员发起自主目标。', 403);
          input.alignId = await alignedCompanyGoal(user, root, ownerId, month, range);
        }
        rootInput = input;
      }
      const next = {
        id: 'g-' + crypto.randomUUID(), parent_id: parent?.id || null, scope: input.scope, kind: input.kind,
        title: input.title, note: input.note, unit: input.unit, target: input.target,
        align_mode: input.alignMode, guardrail: input.guardrail, challenge_level: input.challengeLevel,
        start_date: input.startDate, end_date: input.endDate, owner_id: input.ownerId, members: input.memberIds,
        org_ids: input.orgIds, align_id: input.alignId, sort: node.sort
      };
      planned.set(node.id, next);
      nextModel.goals.set(next.id, next);
    }
    const id = planned.get(goalId).id;
    await saveTree(user, [...planned.values()]);
    const inserted = await db.run(`INSERT INTO goal_monthly_reuses(goal_id,source_id,series_id,target_month,actor_id,request_id,request_hash,node_count)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, id, goalId, series, month, user.id, requestId, requestHash, planned.size);
    requireCondition(inserted.rowCount === 1, cycleConflict, 409);
    const seq = await emitCreated(user, id, rootInput, {reused: true});
    const ids = [...nextModel.goals.keys()];
    await touch(ids, seq, ids);
    return {id, count: planned.size, month, seq};
  }
  return {reuseGoal, relatedCycles};
}

module.exports = {monthlyReuse};
