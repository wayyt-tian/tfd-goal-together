'use strict';

function createPersonResults({
  db, requireCondition, userById, allDepartments, canAccessReview, selectedMonthRange, today,
  model, visibility, isLinked, goalInMonth, descendants, rollupIdsFor, round4
}) {
  const indexOfMonth = key => Number(key.slice(0, 4)) * 12 + Number(key.slice(5)) - 1;
  const keyOfMonth = index => String(Math.floor(index / 12)).padStart(4, '0') + '-' + String(index % 12 + 1).padStart(2, '0');
  const counters = () => ({ownedCount: 0, collabCount: 0, doneCount: 0, checkinCount: 0, recognizedCount: 0});

  function countInto(summary, owner, status, facts) {
    if (owner) {
      summary.ownedCount++;
      if (status === 'done') summary.doneCount++;
    } else summary.collabCount++;
    summary.checkinCount += facts.myRecords;
    summary.recognizedCount += facts.recognizedCount;
  }

  async function progressByGoal(m, visible, linked, targetId, range, day) {
    const edges = [];
    for (const goal of linked) {
      const tree = [goal, ...descendants(m, goal)];
      const sources = goal.kind === 'measure' ? rollupIdsFor(goal, tree) : tree.map(node => node.id);
      for (const id of sources) {
        if (visible.get(id) === 'own') edges.push({id: goal.id, source: id});
      }
    }
    const facts = new Map();
    if (!edges.length) return facts;
    const rows = await db.many(`WITH progress AS (
        SELECT g.id, g.kind, c.value, r.checkin_id,
          c.goal_id = g.id AND c.author_id = ? AS authored,
          CASE WHEN c.date NOT BETWEEN g.start_date AND g.end_date THEN 'outsidePeriod'
               WHEN c.date NOT BETWEEN ? AND ? THEN 'outsideRange'
               ELSE to_char(c.date, 'YYYY-MM') END AS period
        FROM jsonb_to_recordset(?::jsonb) AS paths(id text, source text)
        JOIN goals g ON g.id = paths.id
        JOIN checkins c ON c.goal_id = paths.source
        LEFT JOIN checkin_recognitions r ON r.checkin_id = c.id
        WHERE c.voided_at IS NULL AND c.date <= ?
          AND (c.value IS NOT NULL OR c.signal IS NOT NULL OR c.confidence IS NOT NULL OR c.blocker <> '' OR c.ask_uid IS NOT NULL)
      )
      SELECT id, period, SUM(value) AS value, COUNT(*) FILTER (WHERE kind = 'action' OR value IS NOT NULL) AS records,
        SUM(value) FILTER (WHERE authored) AS my_value, COUNT(*) FILTER (WHERE authored) AS my_records,
        COUNT(value) FILTER (WHERE authored) AS my_value_records, COUNT(checkin_id) FILTER (WHERE authored) AS recognized_count
      FROM progress GROUP BY id, period`, targetId, range[0], range[1], JSON.stringify(edges), day);
    for (const row of rows) {
      if (!facts.has(row.id)) facts.set(row.id, new Map());
      facts.get(row.id).set(row.period, row);
    }
    return facts;
  }

  return async function personResults(user, targetId, from, to) {
    const target = userById(targetId);
    requireCondition(target, '成员不存在。', 404);
    requireCondition(canAccessReview(user, target.id), '仅本人、业务上级与公司负责人可查看个人成果。', 403);
    requireCondition(from && to, '请选择起止月份。');
    const range = [selectedMonthRange(from)[0], selectedMonthRange(to)[1]];
    const start = indexOfMonth(from);
    const count = indexOfMonth(to) - start + 1;
    requireCondition(count > 0, '结束月份不能早于开始月份。');
    requireCondition(count <= 12, '一次最多可查看 12 个月。');
    const day = today();
    const m = model();
    const {visible} = visibility(user);
    const linked = [...m.goals.values()].filter(g => visible.get(g.id) === 'own' && isLinked(target, g) && goalInMonth(g, range));
    const progress = await progressByGoal(m, visible, linked, target.id, range, day);
    const saved = await db.many(`SELECT period, self_submitted_at, calibrated_at, calibration_tier
      FROM period_reviews WHERE user_id=? AND period BETWEEN ? AND ?`, target.id, from, to);
    const months = Array.from({length: count}, (_, i) => {
      const month = keyOfMonth(start + i);
      const row = saved.find(item => item.period === month);
      return {
        month, ...counters(),
        review: {selfSubmittedAt: row?.self_submitted_at ?? null, calibratedAt: row?.calibrated_at ?? null, calibrationTier: row?.calibration_tier || ''}
      };
    });
    const summary = counters();
    const goals = linked.map(g => {
      const owner = g.owner_id === target.id;
      const stat = m.stats.get(g.id);
      const measured = g.kind === 'measure';
      const byMonth = progress.get(g.id);
      const factsFor = key => {
        const row = byMonth?.get(key);
        return {
          value: measured ? row?.value ?? 0 : null, records: row?.records ?? 0,
          myValue: measured ? row?.my_value ?? 0 : null, myRecords: row?.my_records ?? 0,
          myValueRecords: row?.my_value_records ?? 0, recognizedCount: row?.recognized_count ?? 0
        };
      };
      const monthlyFacts = [];
      for (const period of months) {
        if (period.month < g.start_date.slice(0, 7) || period.month > g.end_date.slice(0, 7)) continue;
        const facts = factsFor(period.month);
        monthlyFacts.push({month: period.month, ...facts});
        countInto(period, owner, stat.status, facts);
      }
      const sum = key => round4(monthlyFacts.reduce((s, row) => s + row[key], 0));
      const result = {
        id: g.id, title: g.title, role: owner ? 'owner' : 'collaborator',
        ownerId: g.owner_id, ownerName: userById(g.owner_id)?.name || '',
        scope: g.scope, kind: g.kind, unit: g.unit, target: g.target, value: stat.value,
        completion: stat.completion, status: stat.status, alignMode: g.align_mode,
        challengeLevel: g.challenge_level, guardrail: g.guardrail, startDate: g.start_date, endDate: g.end_date,
        monthlyFacts, outsidePeriod: factsFor('outsidePeriod'), outsideRange: factsFor('outsideRange'),
        rangeValue: measured ? sum('value') : null, rangeRecords: sum('records'),
        myValue: measured ? sum('myValue') : null, myValueRecords: sum('myValueRecords'),
        myRecords: sum('myRecords'), recognizedCount: sum('recognizedCount')
      };
      countInto(summary, owner, stat.status, result);
      return result;
    });
    goals.sort((a, b) => b.startDate.localeCompare(a.startDate) || b.role.localeCompare(a.role) || a.title.localeCompare(b.title, 'zh') || a.id.localeCompare(b.id));
    const dept = target.department_id == null ? '公司直属' : allDepartments().find(d => d.id === target.department_id)?.name || '未分配部门';
    return {from, to, today: day, person: {id: target.id, name: target.name, title: target.title || '', dept}, summary, months, goals};
  };
}

module.exports = {createPersonResults};
