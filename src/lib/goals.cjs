'use strict';

// 目标领域：一棵可以一直往下拆的目标树。
// 公司目标、部门目标、个人份额、关键动作、自主目标都是 goal；每个 goal 有一个负责人和若干协作者。
// 汇总、可见范围和权限全部在服务端计算，前端只做展示。
const crypto = require('node:crypto');
const MAX_DEPTH = 6;
const DEFAULT_SETTINGS = {
  openness: 'path',
  staleDays: 7,
  healthLine: 0.05,
  watchLine: 0.15
};
const SIGNALS = new Set(['ok', 'watch', 'help']);
const ALIGN_MODES = new Set(['rollup', 'driver']);
const CHALLENGE_LEVELS = new Set(['committed', 'stretch']);
const CONFIDENCE_LEVELS = new Set(['high', 'medium', 'low']);
const CALIBRATION_TIERS = new Set(['', 'exceeds', 'meets', 'developing']);
// 历史 OK 代表已知悉；只在读取和幂等比较时归为“收到”，原始数据保持不变。
const publicReaction = reaction => reaction === 'ok' ? 'get' : reaction;
const DAY = 86400000;
const dayNum = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / DAY;
const round4 = v => Math.round(v * 10000) / 10000;
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const monthRange = period => {
  const lastDay = new Date(`${period}-01T00:00:00.000Z`);
  lastDay.setUTCDate(32);
  lastDay.setUTCDate(0);
  return [`${period}-01`, lastDay.toISOString().slice(0, 10)];
};
function createGoalDomain(ctx) {
  const {
    db,
    RequestError,
    requireCondition,
    now,
    today,
    readMeta,
    writeMeta,
    allUsers,
    allDepartments,
    userById
  } = ctx;
  const fail = (status, message) => {
    throw new RequestError(status, message);
  };

  // ---------- 设置 ----------
  function settings() {
    return {
      ...DEFAULT_SETTINGS,
      ...JSON.parse(readMeta('settings') || '{}')
    };
  }
  async function saveSettings(user, body) {
    requireCondition(user.role === 'owner', '只有公司负责人可以调整规则。', 403);
    const next = settings();
    if (body.openness !== undefined) {
      requireCondition(['path', 'open'].includes(body.openness), '可见范围设置无效。');
      next.openness = body.openness;
    }
    if (body.staleDays !== undefined) {
      requireCondition(Number.isInteger(body.staleDays) && body.staleDays >= 3 && body.staleDays <= 30, '多久没更新算“很久”，请填 3 到 30 天。');
      next.staleDays = body.staleDays;
    }
    for (const key of ['healthLine', 'watchLine']) if (body[key] !== undefined) {
      requireCondition(typeof body[key] === 'number' && body[key] >= 0 && body[key] <= 0.5, '节奏阈值需要在 0 到 50 个点之间。');
      next[key] = body[key];
    }
    requireCondition(next.watchLine >= next.healthLine, '“落后”阈值需要大于或等于“稍慢”阈值。');
    await writeMeta('settings', JSON.stringify(next));
    return emit(user.id, 'settings.changed', null, null, {});
  }

  // ---------- 事件与游标 ----------
  async function emit(actorId, type, goalId, refId, payload = {}) {
    const result = await db.run('INSERT INTO events(created_at,actor_id,type,goal_id,ref_id,payload) VALUES (?,?,?,?,?,?)', now(), actorId ?? null, type, goalId ?? null, refId ?? null, JSON.stringify(payload));
    const seq = Number(result.id);
    db.context().seq = seq;
    db.context().eventTypes.add(type);
    return seq;
  }
  const currentSeq = () => db.context().seq;
  async function touch(ids, seq, createdIds = []) {
    const unique = [...new Set(ids)];
    if (createdIds.length) {
      await db.run('UPDATE goals SET seq=?, created_seq=CASE WHEN id=ANY(?::text[]) THEN ? ELSE created_seq END WHERE id=ANY(?::text[])', seq, createdIds, seq, unique);
    } else if (unique.length) await db.run('UPDATE goals SET seq=? WHERE id=ANY(?::text[])', seq, unique);
    for (const id of unique) db.context().dirty.add(id);
  }

  // ---------- 读模型（按游标缓存） ----------
  let sharedCache = null;
  function model() {
    return db.context().model;
  }
  async function prepareModel() {
    const context = db.context();
    const key = currentSeq() + '|' + today();
    if (context.model && context.model.key === key) return context.model;
    if ((!context.write || context.eventTypes.size === 0) && sharedCache?.key === key) return context.model = sharedCache;
    const rows = await db.many('SELECT * FROM goals');
    const goals = new Map(rows.map(row => [row.id, {
      ...row,
      align_mode: row.align_mode || 'rollup',
      guardrail: row.guardrail || '',
      challenge_level: row.challenge_level || 'committed',
      orgIds: JSON.parse(row.org_ids || '[]'),
      members: []
    }]));
    for (const member of await db.many('SELECT goal_id,user_id FROM goal_members ORDER BY added_at')) goals.get(member.goal_id)?.members.push(member.user_id);
    const kids = new Map();
    for (const goal of goals.values()) if (goal.parent_id && !goal.archived_at) {
      if (!kids.has(goal.parent_id)) kids.set(goal.parent_id, []);
      kids.get(goal.parent_id).push(goal);
    }
    for (const list of kids.values()) list.sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));
    const t = today();
    const previous = context.model || context.previousModel || sharedCache;
    const incremental = previous && previous.day === t && context.dirty.size && [...context.eventTypes].every(type => ['checkin.created', 'checkin.voided', 'checkin.restored', 'goal.achieved'].includes(type));
    const changed = incremental ? [...context.dirty] : null;
    const agg = incremental ? new Map(previous.agg) : new Map();
    if (changed) for (const id of changed) agg.delete(id);
    for (const row of await db.many(`SELECT goal_id, SUM(CASE WHEN value IS NOT NULL AND date<=? THEN value ELSE 0 END) AS own,
        MAX(CASE WHEN (value IS NOT NULL OR signal IS NOT NULL OR confidence IS NOT NULL OR blocker <> '') AND date<=? THEN date END) AS last_date,
        SUM(CASE WHEN value IS NOT NULL OR signal IS NOT NULL OR confidence IS NOT NULL OR blocker <> '' THEN 1 ELSE 0 END) AS updates
        FROM checkins WHERE voided_at IS NULL ${changed ? 'AND goal_id=ANY(?::text[])' : ''} GROUP BY goal_id`, t, t, ...(changed ? [changed] : []))) agg.set(row.goal_id, row);
    const signals = incremental ? new Map(previous.signals) : new Map();
    const states = incremental && previous.states ? new Map(previous.states) : new Map();
    if (changed) for (const id of changed) {
      signals.delete(id);
      states.delete(id);
    }
    for (const row of await db.many(`SELECT DISTINCT ON (goal_id) goal_id,signal,confidence,blocker,ask_uid,date,author_id FROM checkins WHERE voided_at IS NULL AND (signal IS NOT NULL OR confidence IS NOT NULL OR blocker <> '' OR ask_uid IS NOT NULL) AND date<=? ${changed ? 'AND goal_id=ANY(?::text[])' : ''} ORDER BY goal_id,date DESC,created_at DESC,ordinal DESC`, t, ...(changed ? [changed] : []))) {
      if (row.signal) signals.set(row.goal_id, row.signal);
      states.set(row.goal_id, {
        signal: row.signal || null,
        confidence: row.confidence || null,
        blocker: row.blocker || '',
        askUserId: row.ask_uid || null,
        date: row.date || null,
        authorId: row.author_id || null
      });
    }
    const config = settings();
    const stats = incremental ? new Map(previous.stats) : new Map();
    if (changed) for (const id of changed) stats.delete(id);
    const T = dayNum(t);
    const visit = goal => {
      if (stats.has(goal.id)) return stats.get(goal.id);
      const children = kids.get(goal.id) || [];
      const childStats = children.map(visit);
      const a = agg.get(goal.id) || {
        own: 0,
        last_date: null,
        updates: 0
      };
      const S = dayNum(goal.start_date),
        E = dayNum(goal.end_date);
      const timeProgress = T < S ? 0 : T > E ? 1 : (T - S + 1) / (E - S + 1);
      let value = null,
        completion = null,
        assigned = null,
        gap = null;
      const driverIndices = [];
      if (goal.kind === 'measure') {
        value = Number(a.own) || 0;
        assigned = 0;
        children.forEach((child, index) => {
          const isRollup = child.kind === 'measure' && child.unit === goal.unit && (child.align_mode || 'rollup') !== 'driver';
          if (isRollup) {
            value += childStats[index].value;
            assigned += child.target || 0;
          } else {
            driverIndices.push(index);
          }
        });
        value = round4(value);
        assigned = round4(assigned);
        completion = goal.target > 0 ? value / goal.target : null;
        gap = round4((goal.target || 0) - assigned);
      } else if (children.length) {
        completion = childStats.reduce((sum, s) => sum + Math.min(1, s.completion ?? 0), 0) / children.length;
        children.forEach((child, index) => {
          if (child.align_mode === 'driver') driverIndices.push(index);
        });
      } else completion = goal.done_at ? 1 : 0;
      const driverCount = driverIndices.length;
      const driverCompletion = driverCount ? round4(driverIndices.reduce((sum, idx) => sum + Math.min(1, childStats[idx].completion ?? 0), 0) / driverCount) : null;
      const since = Math.max(S, isDate(String(goal.created_at).slice(0, 10)) ? dayNum(goal.created_at.slice(0, 10)) : S);
      let systemStatus;
      const done = Boolean(goal.done_at) || goal.kind === 'measure' && goal.target > 0 && value >= goal.target - 1e-9 || goal.kind === 'action' && children.length > 0 && completion >= 1 - 1e-9;
      if (done) systemStatus = 'done';else if (T < S) systemStatus = 'upcoming';else if (goal.kind === 'measure' && !(goal.target > 0)) systemStatus = 'neutral';else if (goal.kind === 'action' && !children.length) systemStatus = T > E ? 'risk' : E - T <= 2 ? 'watch' : 'ok';else {
        const deviation = completion - timeProgress;
        systemStatus = deviation >= -config.healthLine - 1e-9 ? 'ok' : deviation >= -config.watchLine - 1e-9 ? 'watch' : 'risk';
        // 观察期：目标开始（或创建）的头 3 天不判定落后，给大家起步的时间
        if (!children.length && T - since < 3 && systemStatus !== 'ok') systemStatus = 'ok';
      }
      const state = states.get(goal.id) || null;
      const signal = signals.get(goal.id) || null;
      const confidence = systemStatus === 'done' ? null : state?.confidence || null;
      const freshConfidence = Boolean(confidence && state?.date && T - dayNum(state.date) <= config.staleDays);
      let status = systemStatus;
      if (!['done', 'upcoming', 'neutral'].includes(systemStatus)) {
        if (confidence === 'low') status = 'risk';
        else if (freshConfidence && confidence === 'high' && T <= E) status = 'ok';
        else if (freshConfidence && confidence === 'medium' && T <= E && systemStatus === 'risk') status = 'watch';
      }
      const blocker = status === 'done' ? '' : state?.blocker || '';
      const askUserId = status === 'done' ? null : state?.askUserId || null;
      const blocked = status !== 'done' && Boolean(signal === 'help' || confidence === 'low' || blocker);
      const lastDate = [a.last_date, ...childStats.map(s => s.lastDate)].filter(Boolean).sort().pop() || null;
      const ownLast = a.last_date || null;
      const active = !['done', 'upcoming'].includes(status) && !(goal.kind === 'measure' && !(goal.target > 0));
      const stale = !children.length && active && T - since >= config.staleDays && (!ownLast || T - dayNum(ownLast) > config.staleDays);
      const leaf = {
        total: 0,
        risk: 0,
        watch: 0,
        done: 0,
        help: 0,
        stale: 0
      };
      if (!children.length) {
        leaf.total = 1;
        if (status === 'risk') leaf.risk = 1;
        if (status === 'watch') leaf.watch = 1;
        if (status === 'done') leaf.done = 1;
        if (blocked && status !== 'done') leaf.help = 1;
        if (stale) leaf.stale = 1;
      } else for (const s of childStats) for (const k of Object.keys(leaf)) leaf[k] += s.leaf[k];
      if (children.length && blocked && status !== 'done') leaf.help += 1;
      const people = new Set([goal.owner_id, ...goal.members]);
      for (const s of childStats) for (const id of s.people) people.add(id);
      const stat = {
        value,
        target: goal.kind === 'measure' ? goal.target : null,
        completion: completion === null ? null : round4(completion),
        timeProgress: round4(timeProgress),
        deviation: completion === null ? null : round4(completion - timeProgress),
        status,
        systemStatus,
        signal,
        confidence,
        confidenceDate: state?.date || null,
        blocker,
        askUserId,
        blocked,
        stale,
        assigned,
        gap,
        driverCount,
        driverCompletion,
        childCount: children.length,
        leaf,
        lastDate,
        ownLast,
        updates: Number(a.updates) || 0,
        daysLeft: Math.max(0, E - T),
        people
      };
      stats.set(goal.id, stat);
      return stat;
    };
    for (const goal of goals.values()) if (!goal.archived_at) visit(goal);
    context.model = {
      key,
      day: t,
      agg,
      signals,
      states,
      goals,
      kids,
      stats,
      settings: config,
      visibility: new Map(),
      teams: new Map()
    };
    if (!context.write) sharedCache = context.model;
    return context.model;
  }
  function ancestors(m, goal) {
    const list = [];
    let cursor = goal.parent_id ? m.goals.get(goal.parent_id) : null;
    while (cursor) {
      list.push(cursor);
      cursor = cursor.parent_id ? m.goals.get(cursor.parent_id) : null;
    }
    return list;
  }
  function descendants(m, goal, out = []) {
    for (const child of m.kids.get(goal.id) || []) {
      out.push(child);
      descendants(m, child, out);
    }
    return out;
  }
  function subtreeHeight(m, goal) {
    // 已归档下级仍保留原父级，未来恢复时也必须符合层级上限。
    const allKids = new Map();
    for (const node of m.goals.values()) if (node.parent_id) {
      if (!allKids.has(node.parent_id)) allKids.set(node.parent_id, []);
      allKids.get(node.parent_id).push(node);
    }
    const height = node => 1 + Math.max(0, ...(allKids.get(node.id) || []).map(height));
    return height(goal);
  }
  const depthOf = (m, goal) => ancestors(m, goal).length + 1;
  const rootOf = (m, goal) => ancestors(m, goal).pop() || goal;

  // ---------- 组织关系：团队 = 汇报线下属 ∪ 所负责部门（含下级）成员 ----------
  function teamOf(userId) {
    const m = model();
    if (m.teams.has(userId)) return m.teams.get(userId);
    const users = allUsers();
    const reports = new Map();
    for (const u of users) if (u.manager_id) {
      if (!reports.has(u.manager_id)) reports.set(u.manager_id, []);
      reports.get(u.manager_id).push(u.id);
    }
    const team = new Set();
    const queue = [...(reports.get(userId) || [])];
    while (queue.length) {
      const id = queue.shift();
      if (id === userId || team.has(id)) continue;
      team.add(id);
      queue.push(...(reports.get(id) || []));
    }
    const departments = allDepartments();
    const managed = departments.filter(d => d.manager_id === userId).map(d => d.id);
    const deptIds = new Set(managed);
    for (let grown = true; grown;) {
      grown = false;
      for (const d of departments) if (d.parent_id && deptIds.has(d.parent_id) && !deptIds.has(d.id)) {
        deptIds.add(d.id);
        grown = true;
      }
    }
    for (const u of users) if (u.id !== userId && deptIds.has(u.department_id)) team.add(u.id);
    const active = new Set(users.filter(u => u.active).map(u => u.id));
    const result = {
      team,
      managedDepartmentIds: managed,
      directReports: (reports.get(userId) || []).filter(id => active.has(id)),
      activeTeam: [...team].filter(id => active.has(id)).length
    };
    m.teams.set(userId, result);
    return result;
  }
  function roleOf(user) {
    return user.role === 'owner' ? 'admin' : teamOf(user.id).activeTeam ? 'lead' : 'member';
  }

  // ---------- 可见范围 ----------
  function visibility(user) {
    const m = model();
    if (m.visibility.has(user.id)) return m.visibility.get(user.id);
    const {
      team
    } = teamOf(user.id);
    const visible = new Map(); // id -> 'own' | 'context'
    if (user.role === 'owner') {
      for (const goal of m.goals.values()) if (!goal.archived_at) visible.set(goal.id, 'own');
    } else {
      const involved = id => id === user.id || team.has(id);
      const seeds = [...m.goals.values()].filter(goal => !goal.archived_at && (involved(goal.owner_id) || goal.members.some(involved)));
      for (const seed of seeds) {
        visible.set(seed.id, 'own');
        for (const d of descendants(m, seed)) visible.set(d.id, 'own');
      }
      if (m.settings.openness === 'open') for (const goal of m.goals.values()) if (!goal.archived_at && goal.scope === 'company' && !visible.has(goal.id)) visible.set(goal.id, 'own');
      for (const id of [...visible.keys()]) for (const a of ancestors(m, m.goals.get(id))) if (!visible.has(a.id)) visible.set(a.id, 'context');
    }
    const result = {
      visible,
      team
    };
    m.visibility.set(user.id, result);
    return result;
  }
  function canSee(user, goal) {
    return visibility(user).visible.has(goal.id);
  }

  // ---------- 权限 ----------
  function isLinked(user, goal) {
    return goal.owner_id === user.id || goal.members.includes(user.id);
  }
  function canManage(user, goal, m = model()) {
    if (user.role === 'owner') return true;
    if (ancestors(m, goal).some(a => a.owner_id === user.id)) return true;
    return teamOf(user.id).team.has(goal.owner_id);
  }
  function canEditCore(user, goal, m = model()) {
    if (goal.scope === 'company' && !goal.parent_id) return user.role === 'owner';
    return canManage(user, goal, m) || goal.created_by === user.id || goal.scope === 'personal' && !goal.parent_id && goal.owner_id === user.id;
  }
  function canEditMeta(user, goal, m = model()) {
    return canEditCore(user, goal, m) || goal.owner_id === user.id;
  }
  function canAddChild(user, goal, m = model()) {
    return isLinked(user, goal) || canManage(user, goal, m);
  }
  function permsFor(user, goal, m) {
    return {
      edit: canEditMeta(user, goal, m),
      core: canEditCore(user, goal, m),
      child: canAddChild(user, goal, m) && depthOf(m, goal) < MAX_DEPTH,
      checkin: isLinked(user, goal),
      recognize: goal.owner_id === user.id || canManage(user, goal, m),
      archive: canEditCore(user, goal, m),
      join: goal.scope === 'company' && goal.owner_id !== user.id
    };
  }

  // ---------- 序列化 ----------
  function publicGoal(user, goal, m, mode) {
    const stat = m.stats.get(goal.id);
    const visibleChildren = (m.kids.get(goal.id) || []).filter(child => canSee(user, child)).length;
    return {
      id: goal.id,
      parentId: goal.parent_id,
      scope: goal.scope,
      kind: goal.kind,
      title: goal.title,
      note: goal.note,
      unit: goal.unit,
      target: goal.target,
      alignMode: goal.align_mode || 'rollup',
      guardrail: goal.guardrail || '',
      challengeLevel: goal.challenge_level || 'committed',
      startDate: goal.start_date,
      endDate: goal.end_date,
      ownerId: goal.owner_id,
      memberIds: goal.members,
      orgIds: goal.orgIds,
      alignId: goal.align_id && visibility(user).visible.has(goal.align_id) ? goal.align_id : null,
      createdBy: goal.created_by,
      createdAt: goal.created_at,
      updatedAt: goal.updated_at,
      version: goal.version,
      doneAt: goal.done_at,
      sort: goal.sort,
      seq: goal.seq,
      context: mode === 'context',
      hiddenChildren: Math.max(0, (stat?.childCount || 0) - visibleChildren),
      stat: stat ? {
        ...stat,
        people: stat.people.size
      } : null,
      perms: permsFor(user, goal, m)
    };
  }
  function visibleGoals(user) {
    const m = model();
    const {
      visible
    } = visibility(user);
    return [...visible.entries()].map(([id, mode]) => publicGoal(user, m.goals.get(id), m, mode));
  }
  function myGoalsByCreation(user) {
    const access = visibility(user);
    if (access.byCreation) return access.byCreation;
    const {goals} = model();
    const byCreation = new Map();
    for (const id of access.visible.keys()) {
      const node = goals.get(id);
      if (!node.created_seq || !isLinked(user, node)) continue;
      if (!byCreation.has(node.created_seq)) byCreation.set(node.created_seq, []);
      const ids = byCreation.get(node.created_seq);
      if (node.parent_id) ids.push(id);
      else ids.unshift(id);
    }
    access.byCreation = byCreation;
    return byCreation;
  }
  function publicEvent(user, row, cheerCounts, mine, reactions = new Map()) {
    const payload = JSON.parse(row.payload || '{}');
    if (row.type === 'goal.created' && payload.reused === true) payload.myPlanIds = myGoalsByCreation(user).get(row.seq) || [];
    if (row.type === 'goal.updated' && payload.changes?.parentId) {
      const m = model();
      for (const [index, key] of [[0, 'fromParentTitle'], [1, 'toParentTitle']]) {
        const id = payload.changes.parentId[index];
        const related = id && m.goals.get(id);
        if (id && !(related && (user.role === 'owner' || canSee(user, related)))) payload[key] = null;
      }
    }
    if (row.type === 'goal.updated' && payload.changes?.alignId) {
      const visible = visibility(user).visible;
      const [before, after] = payload.changes.alignId;
      if (after && !visible.has(after) || !after && !visible.has(before)) delete payload.changes.alignId;
      else if (!visible.has(before)) payload.changes.alignId[0] = null;
    }
    const withdrawnComment = row.type === 'checkin.created' && payload.comment === true && payload.voided === true;
    if (withdrawnComment && row.actor_id !== user.id) {
      payload.note = '';
      payload.mentions = [];
    }
    return {
      seq: row.seq,
      at: row.created_at,
      actorId: row.actor_id,
      type: row.type,
      goalId: row.goal_id,
      refId: row.ref_id,
      data: payload,
      cheers: cheerCounts.get(row.seq) || 0,
      cheered: mine.has(row.seq),
      reactions: withdrawnComment ? [] : reactions.get(row.seq) || []
    };
  }
  const FEED_TYPES = ['goal.created', 'goal.split', 'goal.updated', 'goal.archived', 'goal.restored', 'goal.done', 'goal.reopened', 'goal.achieved', 'checkin.created', 'member.joined', 'member.added'];
  function selectedMonthRange(month) {
    if (month === null) return null;
    requireCondition(typeof month === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month), '月份格式不正确，请使用 YYYY-MM。');
    return monthRange(month);
  }
  const goalInMonth = (goal, range) => !range || goal && goal.start_date <= range[1] && goal.end_date >= range[0];
  async function eventsFor(user, {
    before = null,
    after = null,
    limit = 30,
    goalId = null,
    subtree = false,
    filter = 'all',
    personId = null,
    month = null,
    eventSeq = null
  } = {}) {
    const range = selectedMonthRange(month);
    if (eventSeq !== null) requireCondition(Number.isSafeInteger(Number(eventSeq)) && Number(eventSeq) > 0, '动态编号无效。');
    const m = model();
    const {
      visible,
      team
    } = visibility(user);
    let goalSet = null;
    if (goalId) {
      const goal = m.goals.get(goalId);
      requireCondition(goal && visible.has(goalId), '目标不存在或没有查看权限。', 404);
      goalSet = new Set([goalId, ...(subtree ? descendants(m, goal).map(g => g.id) : [])]);
    }
    const allowed = [...visible.keys()].filter(id => {
      if (goalSet && !goalSet.has(id)) return false;
      const goal = m.goals.get(id);
      return goalInMonth(goal, range);
    });
    if (!allowed.length) return { items: [], next: null };
    const clauses = ['type=ANY(?::text[])', 'goal_id=ANY(?::text[])'];
    const params = [FEED_TYPES, allowed];
    if (eventSeq !== null) { clauses.push('seq=?'); params.push(Number(eventSeq)); }
    if (before) { clauses.push('seq<?'); params.push(Number(before)); }
    if (after) { clauses.push('seq>?'); params.push(Number(after)); }
    const ownerFor = id => '(actor_id=? OR goal_id IN (SELECT id FROM goals WHERE owner_id=?) OR payload->\'ownerIds\' @> ?::jsonb)';
    if (filter === 'mine' || filter === 'focus') {
      const matches = [`actor_id=? OR goal_id IN (SELECT id FROM goals WHERE owner_id=?) OR goal_id IN (SELECT goal_id FROM goal_members WHERE user_id=?) OR payload->'ownerIds' @> ?::jsonb`,
        `(type='goal.created' AND payload->>'reused'='true' AND seq=ANY(?::bigint[]))`];
      params.push(user.id, user.id, user.id, JSON.stringify([user.id]), [...myGoalsByCreation(user).keys()]);
      if (filter === 'focus') {
        matches.push(`(type='checkin.created' AND (payload->>'signal'=ANY(?::text[]) OR payload->>'confidence'=ANY(?::text[]) OR COALESCE(payload->>'blocker','')<>'')) OR type=ANY(?::text[])`);
        params.push(['help', 'watch'], ['low', 'medium'], ['goal.achieved', 'goal.done']);
      }
      clauses.push('(' + matches.join(' OR ') + ')');
    }
    if (filter === 'team') {
      clauses.push('(actor_id=ANY(?::integer[]) OR goal_id IN (SELECT id FROM goals WHERE owner_id=ANY(?::integer[])))');
      params.push([...team], [...team]);
    }
    if (filter === 'help') {
      clauses.push("type='checkin.created' AND (payload->>'signal'=ANY(?::text[]) OR payload->>'confidence'=ANY(?::text[]) OR COALESCE(payload->>'blocker','')<>'')");
      params.push(['help', 'watch'], ['low', 'medium']);
    }
    if (filter === 'new') {
      clauses.push('type=ANY(?::text[])');
      params.push(['goal.created', 'goal.split']);
    }
    if (personId) {
      clauses.push(ownerFor(personId));
      params.push(personId, personId, JSON.stringify([personId]));
    }
    const want = Math.min(100, Math.max(1, Number(limit) || 30));
    const out = await db.many(`SELECT * FROM events WHERE ${clauses.join(' AND ')} ORDER BY seq DESC LIMIT ?`, ...params, want);
    const cursor = out.at(-1)?.seq || null;
    return {
      items: await publicEvents(user, out),
      next: out.length >= want ? cursor : null
    };
  }
  async function publicEvents(user, rows) {
    const seqs = rows.map(row => row.seq);
    const cheerCounts = new Map(), mine = new Set(), reactions = new Map();
    if (seqs.length) {
      for (const row of await db.many('SELECT event_seq, COUNT(*) AS n FROM cheers WHERE event_seq=ANY(?::bigint[]) GROUP BY event_seq', seqs)) cheerCounts.set(row.event_seq, row.n);
      for (const row of await db.many('SELECT event_seq FROM cheers WHERE user_id=? AND event_seq=ANY(?::bigint[])', user.id, seqs)) mine.add(row.event_seq);
      for (const row of await db.many('SELECT event_seq,reaction,user_id FROM event_reactions WHERE event_seq=ANY(?::bigint[]) ORDER BY created_at,user_id', seqs)) {
        if (!reactions.has(row.event_seq)) reactions.set(row.event_seq, []);
        const groups = reactions.get(row.event_seq);
        const key = publicReaction(row.reaction);
        let group = groups.find(item => item.key === key);
        if (!group) groups.push(group = { key, userIds: [] });
        group.userIds.push(row.user_id);
      }
    }
    return rows.map(row => publicEvent(user, row, cheerCounts, mine, reactions));
  }

  // ---------- 评论提及、回复和站内通知 ----------
  function mentionCandidates(user, goalId, query = '') {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    const needle = typeof query === 'string' ? query.trim().toLocaleLowerCase().slice(0, 80) : '';
    const goalRelated = new Set([goal.owner_id, ...goal.members]);
    const parent = goal.parent_id ? m.goals.get(goal.parent_id) : null;
    if (parent) goalRelated.add(parent.owner_id);
    const { team } = teamOf(user.id);
    const priority = person => {
      if (goalRelated.has(person.id)) return 0;
      if (person.departmentId !== null && person.departmentId === user.department_id) return 1;
      if (person.id === user.manager_id || team.has(person.id)) return 2;
      return 3;
    };
    return peopleList()
      .filter(person => person.active && person.id !== user.id && canSee(userById(person.id), goal) && (!needle || `${person.name} ${person.dept} ${person.title}`.toLocaleLowerCase().includes(needle)))
      .sort((a, b) => priority(a) - priority(b) || a.id - b.id)
      .map(({ id, name, dept }) => ({ id, name, dept }));
  }
  function validatedMentions(user, goal, body, note) {
    if (body.mentions === undefined) return [];
    requireCondition(Array.isArray(body.mentions) && body.mentions.length <= 10, '每条评论最多提及 10 位同事。');
    let end = 0;
    const mentions = body.mentions.map(item => {
      requireCondition(item && Number.isSafeInteger(item.userId) && Number.isInteger(item.start) && Number.isInteger(item.end) && item.start >= end && item.start >= 0 && item.end > item.start && item.end <= note.length, '提及的位置无效，请重新选择同事。');
      const colleague = userById(item.userId);
      requireCondition(colleague && colleague.active && colleague.id !== user.id && canSee(colleague, goal), '所选同事当前无法查看此目标，请重新选择。', 400);
      requireCondition(note.slice(item.start, item.end) === '@' + colleague.name, '提及内容已改变，请重新选择同事。');
      end = item.end;
      return { userId: colleague.id, start: item.start, end: item.end, name: colleague.name };
    });
    return mentions;
  }
  async function effectiveComment(user, seq, goalId = null) {
    requireCondition(Number.isSafeInteger(Number(seq)) && Number(seq) > 0, '评论编号无效。');
    const event = await db.one("SELECT e.* FROM events e JOIN checkins c ON c.id=e.ref_id WHERE e.seq=? AND e.type='checkin.created' AND c.voided_at IS NULL", Number(seq));
    const goal = event && model().goals.get(event.goal_id);
    requireCondition(goal && !goal.archived_at && canSee(user, goal) && (!goalId || goal.id === goalId), '这条评论不存在或已撤回。', 404);
    return event;
  }
  async function addNotification(userId, actorId, kind, eventSeq, sourceSeq = null, reaction = null) {
    if (userId === actorId || !userById(userId)?.active) return;
    await db.run('INSERT INTO notifications(user_id,actor_id,kind,event_seq,source_event_seq,reaction,created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id,kind,event_seq,actor_id) WHERE inactive=0 DO NOTHING', userId, actorId, kind, eventSeq, sourceSeq, reaction, now());
  }
  function notificationScope(user) {
    return [...visibility(user).visible.keys()].filter(id => !model().goals.get(id)?.archived_at);
  }
  function notificationWhere() {
    return `n.user_id=? AND n.inactive=0 AND e.goal_id=ANY(?::text[]) AND c.voided_at IS NULL
      AND (n.source_event_seq IS NULL OR (s.seq IS NOT NULL AND sc.voided_at IS NULL))`;
  }
  const notificationJoins = `FROM notifications n JOIN events e ON e.seq=n.event_seq JOIN checkins c ON c.id=e.ref_id
    LEFT JOIN events s ON s.seq=n.source_event_seq LEFT JOIN checkins sc ON sc.id=s.ref_id`;
  async function notificationUnread(user) {
    return (await db.one(`SELECT COUNT(*) AS n ${notificationJoins} WHERE ${notificationWhere()} AND n.read_at IS NULL`, user.id, notificationScope(user))).n;
  }
  async function notificationsFor(user, { before = null, limit = 20, filter = 'all' } = {}) {
    requireCondition(before === null || /^\d+$/.test(String(before)) && Number.isSafeInteger(Number(before)) && Number(before) > 0, '通知分页编号无效。');
    requireCondition(['all', 'unread'].includes(filter), '通知筛选无效。');
    const clauses = [notificationWhere()], params = [user.id, notificationScope(user)];
    if (before !== null) { clauses.push('n.id<?'); params.push(Number(before)); }
    if (filter === 'unread') clauses.push('n.read_at IS NULL');
    const want = Math.min(50, Math.max(1, Math.floor(Number(limit)) || 20));
    const rows = await db.many(`SELECT n.* ${notificationJoins} WHERE ${clauses.join(' AND ')} ORDER BY n.id DESC LIMIT ?`, ...params, want + 1);
    const page = rows.slice(0, want);
    const seqs = [...new Set(page.flatMap(row => [row.event_seq, row.source_event_seq].filter(Boolean)))];
    const events = seqs.length ? await publicEvents(user, await db.many('SELECT * FROM events WHERE seq=ANY(?::bigint[])', seqs)) : [];
    const bySeq = new Map(events.map(event => [event.seq, event]));
    return {
      items: page.map(row => ({
        id: row.id,
        kind: row.kind,
        at: row.created_at,
        readAt: row.read_at,
        actorId: row.actor_id,
        goalId: bySeq.get(row.event_seq).goalId,
        event: bySeq.get(row.event_seq),
        ...(row.source_event_seq ? { sourceEvent: bySeq.get(row.source_event_seq) } : {}),
        ...(row.reaction ? { reaction: publicReaction(row.reaction) } : {})
      })),
      next: rows.length > want ? page.at(-1).id : null,
      unreadCount: await notificationUnread(user)
    };
  }
  async function readNotification(user, id, body) {
    requireCondition(Number.isSafeInteger(Number(id)) && Number(id) > 0, '通知编号无效。');
    requireCondition(body.read === true, '请指定将通知标为已读。');
    const row = await db.one(`SELECT n.id,n.read_at ${notificationJoins} WHERE ${notificationWhere()} AND n.id=?`, user.id, notificationScope(user), Number(id));
    requireCondition(row, '通知不存在。', 404);
    if (!row.read_at) {
      await db.run('UPDATE notifications SET read_at=? WHERE id=?', now(), row.id);
      await emit(user.id, 'notification.read', null, String(row.id), {});
    }
    return { id: row.id, readAt: row.read_at || now(), unreadCount: await notificationUnread(user) };
  }
  async function setReaction(user, seq, body) {
    requireCondition(body.reaction === null || ['get', 'like', 'cheer'].includes(body.reaction), '反馈表情无效。');
    const event = await effectiveComment(user, seq);
    const existing = await db.one('SELECT reaction FROM event_reactions WHERE event_seq=? AND user_id=?', event.seq, user.id);
    if (publicReaction(existing?.reaction || null) !== body.reaction) {
      if (body.reaction === null) await db.run('DELETE FROM event_reactions WHERE event_seq=? AND user_id=?', event.seq, user.id);
      else await db.run('INSERT INTO event_reactions(event_seq,user_id,reaction,created_at,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(event_seq,user_id) DO UPDATE SET reaction=excluded.reaction,updated_at=excluded.updated_at', event.seq, user.id, body.reaction, now(), now());
      await db.run("UPDATE notifications SET inactive=1 WHERE kind='reaction' AND event_seq=? AND actor_id=? AND inactive=0", event.seq, user.id);
      if (body.reaction !== null) await addNotification(event.actor_id, user.id, 'reaction', event.seq, null, body.reaction);
      await emit(user.id, 'comment.reaction', event.goal_id, String(event.seq), { eventSeq: event.seq, reaction: body.reaction });
    }
    const [result] = await publicEvents(user, [event]);
    return { seq: event.seq, reactions: result.reactions };
  }

  // ---------- 引导、来访 ----------
  async function userState(userId) {
    return (await db.one('SELECT * FROM user_state WHERE user_id=?', userId)) || {
      user_id: userId,
      last_seen_seq: 0,
      onboarded: 0
    };
  }
  async function markSeen(user, body) {
    const state = await userState(user.id);
    const seq = body.seq === undefined ? state.last_seen_seq : Math.min(currentSeq(), Math.max(0, Number(body.seq) || 0));
    const onboarded = body.onboarded === true ? 1 : state.onboarded;
    await db.run('INSERT INTO user_state(user_id,last_seen_seq,onboarded) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET last_seen_seq=GREATEST(user_state.last_seen_seq,excluded.last_seen_seq), onboarded=excluded.onboarded', user.id, seq, onboarded);
  }

  // ---------- 引导数据 ----------
  function peopleList() {
    const departments = new Map(allDepartments().map(d => [d.id, d]));
    return allUsers().map(u => ({
      id: u.id,
      name: u.name,
      title: u.title || '',
      departmentId: u.department_id,
      dept: u.department_id === null ? '公司直属' : departments.get(u.department_id)?.name || '未分配部门',
      managerId: u.manager_id || null,
      active: Boolean(u.active),
      admin: u.role === 'owner',
      version: u.version
    }));
  }
  async function bootstrap(user, extras = {}) {
    const m = model();
    const {
      team,
      managedDepartmentIds,
      directReports
    } = teamOf(user.id);
    const state = await userState(user.id);
    return {
      me: {
        id: user.id,
        name: user.name,
        title: user.title || '',
        departmentId: user.department_id,
        managerId: user.manager_id || null
      },
      access: {
        role: roleOf(user),
        teamIds: [...team],
        directReportIds: directReports,
        managedDepartmentIds
      },
      settings: m.settings,
      today: today(),
      seq: currentSeq(),
      lastSeenSeq: state.last_seen_seq,
      onboarded: Boolean(state.onboarded),
      lastSeenAt: state.last_seen_seq ? (await db.one('SELECT created_at FROM events WHERE seq<=? ORDER BY seq DESC LIMIT 1', state.last_seen_seq))?.created_at || null : null,
      notificationsUnread: await notificationUnread(user),
      cheersReceived: await db.many(`SELECT c.user_id AS "userId", c.event_seq AS seq, c.created_at AS at, e.type, e.goal_id AS "goalId" FROM cheers c JOIN events e ON e.seq=c.event_seq
        WHERE e.actor_id=? AND c.user_id<>? ORDER BY c.created_at DESC LIMIT 12`, user.id, user.id),
      people: peopleList(),
      departments: allDepartments().map(d => ({
        id: d.id,
        name: d.name,
        parentId: d.parent_id,
        version: d.version,
        managerId: d.manager_id
      })),
      goals: visibleGoals(user),
      ...extras
    };
  }
  async function delta(user, since) {
    since = Math.max(0, Number(since) || 0);
    const seq = currentSeq();
    if (seq === since) return {
      seq,
      goals: [],
      removed: [],
      events: [],
      reload: false,
      notificationsUnread: await notificationUnread(user),
      reviewUpdates: []
    };
    const access = seq - since > 500 ? {reload: true} : await db.one(`SELECT
      bool_or(type IN ('org.changed','settings.changed')) AS reload,
      bool_or(type IN ('goal.archived','member.left') OR
        (type='goal.updated' AND jsonb_exists_any(payload->'changes', ARRAY['parentId','scope','ownerId','memberIds']))) AS reduced
      FROM events WHERE seq>?`, since);
    if (access.reload) return {
      seq,
      reload: true,
      notificationsUnread: await notificationUnread(user),
      reviewUpdates: []
    };
    const m = model();
    const {
      visible
    } = visibility(user);
    const changed = (await db.many('SELECT id FROM goals WHERE seq>?', since)).map(row => row.id);
    const goals = [],
      removed = [];
    for (const id of changed) {
      const goal = m.goals.get(id);
      if (visible.has(id)) goals.push(publicGoal(user, goal, m, visible.get(id)));
      else if (access.reduced && (!goal.created_seq || goal.created_seq <= since)) removed.push(id);
    }
    const events = (await eventsFor(user, {
      after: since,
      limit: 50
    })).items;
    const updated = await db.many('SELECT DISTINCT ref_id,type FROM events WHERE seq>? AND type=ANY(?::text[])', since, ['comment.reaction', 'checkin.voided', 'checkin.restored', 'checkin.recognized']);
    const eventSeqs = updated.filter(row => row.type === 'comment.reaction').map(row => Number(row.ref_id));
    const checkinIds = updated.filter(row => row.type !== 'comment.reaction').map(row => row.ref_id);
    if (eventSeqs.length || checkinIds.length) {
      const rows = await db.many("SELECT * FROM events WHERE type='checkin.created' AND (seq=ANY(?::bigint[]) OR ref_id=ANY(?::text[])) AND goal_id=ANY(?::text[])", eventSeqs, checkinIds, [...visible.keys()]);
      for (const event of await publicEvents(user, rows)) {
        const idx = events.findIndex(item => item.seq === event.seq);
        if (idx >= 0) events[idx] = event;
        else events.push(event);
      }
    }
    // 复盘变更只通知当前有查看权限的人，正文始终由受控快照接口返回。
    const reviewUpdates = new Map();
    for (const row of await db.many("SELECT payload FROM events WHERE seq>? AND type='review.saved' ORDER BY seq", since)) {
      const update = JSON.parse(row.payload || '{}');
      if (userById(update.targetId) && canAccessReview(user, update.targetId)) {
        reviewUpdates.set(`${update.targetId}:${update.period}`, { userId: update.targetId, period: update.period, version: update.version });
      }
    }
    return {
      seq,
      goals,
      removed,
      events,
      reload: false,
      notificationsUnread: await notificationUnread(user),
      reviewUpdates: [...reviewUpdates.values()]
    };
  }

  // ---------- 校验 ----------
  function cleanText(value, max) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
  }
  function activeUser(id, label) {
    const u = userById(id);
    requireCondition(u && u.active, `${label}需要是在职的成员。`);
    return u;
  }
  function validNumber(value, label) {
    requireCondition(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12, `${label}需要是有效数字。`);
    return round4(value);
  }
  function normalizeGoalInput(user, body, existing, parent, m, nextScope = null) {
    const scope = nextScope || (existing ? existing.scope : parent ? parent.scope : body.scope === 'company' ? 'company' : 'personal');
    const hasParent = Boolean(parent);
    const kind = body.kind !== undefined ? body.kind : existing ? existing.kind : 'measure';
    requireCondition(['measure', 'action'].includes(kind), '目标类型只能是“有数字”或“做完就行”。');
    const title = body.title !== undefined ? cleanText(body.title, 60) : existing?.title;
    requireCondition(title, '给目标起个名字吧，最多 60 个字。');
    const note = body.note !== undefined ? cleanText(body.note, 500) : existing?.note || '';
    const guardrail = body.guardrail !== undefined ? cleanText(body.guardrail, 120) : existing?.guardrail || '';
    const challengeLevel = body.challengeLevel !== undefined ? String(body.challengeLevel) : existing?.challenge_level || 'committed';
    requireCondition(CHALLENGE_LEVELS.has(challengeLevel), '目标属性只能是“底线承诺”或“挑战突破”。');
    let unit = '',
      target = null;
    if (kind === 'measure') {
      unit = body.unit !== undefined ? cleanText(body.unit, 8) : existing?.unit || parent?.unit || '';
      requireCondition(unit, '有数字的目标需要一个单位，例如 万元、个、场。');
      target = validNumber(body.target !== undefined ? body.target : existing?.target, '目标值');
      requireCondition(target >= 0, '目标值不能是负数。');
    }
    let alignMode;
    if (body.alignMode !== undefined) {
      alignMode = String(body.alignMode);
      requireCondition(ALIGN_MODES.has(alignMode), '计入方式只能是“计入上级总额”或“支撑指标（不累加）”。');
      if (parent && parent.kind === 'measure' && alignMode === 'rollup') {
        requireCondition(kind === 'measure' && unit === parent.unit, '与上级单位不同或做完就行的子目标，将作为支撑指标或关键动作（不计入上级总额）。');
      }
    } else if (!hasParent) {
      alignMode = 'rollup';
    } else if (existing) {
      alignMode = existing.align_mode || 'rollup';
      if (parent && parent.kind === 'measure' && (kind !== 'measure' || unit !== parent.unit)) alignMode = 'driver';
    } else if (parent && parent.kind === 'measure' && (kind !== 'measure' || unit !== parent.unit)) {
      alignMode = 'driver';
    } else {
      alignMode = 'rollup';
    }
    const startDate = body.startDate !== undefined ? body.startDate : existing?.start_date || parent?.start_date;
    const endDate = body.endDate !== undefined ? body.endDate : existing?.end_date || parent?.end_date;
    requireCondition(isDate(startDate) && isDate(endDate), '请选择有效的开始和结束日期。');
    requireCondition(endDate >= startDate, '结束日期不能早于开始日期。');
    requireCondition(dayNum(endDate) - dayNum(startDate) <= 400, '一个目标的周期最长约 13 个月，长期方向可以拆成多段。');
    const ownerId = body.ownerId !== undefined ? Number(body.ownerId) : existing ? existing.owner_id : user.id;
    if (!existing || ownerId !== existing.owner_id) activeUser(ownerId, '负责人');
    let memberIds = body.memberIds !== undefined ? body.memberIds : existing ? existing.members : [];
    requireCondition(Array.isArray(memberIds) && memberIds.length <= 30, '协作者最多 30 位。');
    memberIds = [...new Set(memberIds.map(Number))].filter(id => id !== ownerId);
    const previousMembers = new Set(existing?.members || []);
    for (const id of memberIds) if (!previousMembers.has(id)) activeUser(id, '协作者');
    let orgIds = body.orgIds !== undefined ? body.orgIds : existing ? existing.orgIds : parent?.orgIds || [];
    requireCondition(Array.isArray(orgIds) && orgIds.length <= 10, '归属组织最多选 10 个。');
    const departments = new Set(allDepartments().map(d => d.id));
    orgIds = [...new Set(orgIds.map(Number))];
    requireCondition(orgIds.every(id => departments.has(id)), '请选择现有的组织。');
    let alignId;
    if (body.alignId !== undefined) {
      alignId = body.alignId || null;
    } else {
      alignId = scope === 'personal' && !hasParent ? existing?.align_id || null : null;
    }
    if (alignId && (body.alignId !== undefined || ownerId !== existing?.owner_id)) {
      requireCondition(scope === 'personal' && !hasParent, '只有最上层的自主目标可以挂靠到组织目标。');
      const align = m.goals.get(alignId);
      requireCondition(align && !align.archived_at && align.scope === 'company' && (canSee(user, align) || canSee(userById(ownerId), align)), '挂靠的组织目标不存在或你看不到它。');
    }
    return {
      scope,
      kind,
      title,
      note,
      unit,
      target,
      alignMode,
      guardrail,
      challengeLevel,
      startDate,
      endDate,
      ownerId,
      memberIds,
      orgIds,
      alignId
    };
  }

  // ---------- 写操作 ----------
  const { reuseGoal, relatedCycles } = require('./monthly-reuse.cjs').monthlyReuse({
    db, requireCondition, now, userById, model, descendants, visibility, teamOf, canSee, canEditCore,
    canAddChild, normalizeGoalInput, selectedMonthRange, goalInMonth, currentSeq, emitCreated, touch
  });
  function emitCreated(user, id, input, {parent = null, simulated = false, reused = false} = {}) {
    return emit(user.id, 'goal.created', id, null, {
      title: input.title,
      kind: input.kind,
      scope: input.scope,
      target: input.target,
      unit: input.unit,
      alignMode: input.alignMode,
      challengeLevel: input.challengeLevel,
      parentTitle: parent?.title || null,
      ownerIds: [input.ownerId, ...input.memberIds],
      ...(reused ? {reused: true} : {}),
      simulated
    });
  }
  async function createGoal(user, body) {
    const m = model();
    const id = typeof body.id === 'string' && /^[a-z0-9-]{8,64}$/i.test(body.id) ? body.id : 'g-' + crypto.randomUUID();
    const existingRow = m.goals.get(id);
    if (existingRow) {
      requireCondition(existingRow.created_by === user.id, '目标编号重复。', 409);
      return {
        id,
        seq: currentSeq(),
        duplicate: true
      };
    }
    let parent = null;
    if (body.parentId) {
      parent = m.goals.get(body.parentId);
      requireCondition(parent && !parent.archived_at && canSee(user, parent), '上级目标不存在或你看不到它。', 404);
      requireCondition(canAddChild(user, parent, m), '只有这个目标的负责人、协作者或上级可以在下面继续拆。', 403);
      requireCondition(depthOf(m, parent) < MAX_DEPTH, `目标最多拆 ${MAX_DEPTH} 层，再往下建议直接写成关键动作的说明。`);
    } else if (body.scope === 'company') {
      requireCondition(user.role === 'owner', '公司层面的目标由公司负责人创建；你可以在已关联的目标下面继续拆，或发起自主目标。', 403);
    }
    const input = normalizeGoalInput(user, body, null, parent, m);
    if (!parent && input.scope === 'personal' && input.ownerId !== user.id) {
      requireCondition(user.role === 'owner' || teamOf(user.id).team.has(input.ownerId), '只能为自己或团队成员发起自主目标。', 403);
    }
    const siblings = parent ? m.kids.get(parent.id) || [] : [];
    const sort = siblings.length ? Math.max(...siblings.map(s => s.sort)) + 1 : 0;
    const at = now();
    await db.run(`INSERT INTO goals(id,parent_id,scope,kind,title,note,unit,target,align_mode,guardrail,challenge_level,start_date,end_date,owner_id,org_ids,align_id,created_by,created_at,updated_at,sort)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, parent?.id || null, input.scope, input.kind, input.title, input.note, input.unit, input.target, input.alignMode, input.guardrail, input.challengeLevel, input.startDate, input.endDate, input.ownerId, JSON.stringify(input.orgIds), input.alignId, user.id, at, at, sort);
    const addMember = 'INSERT INTO goal_members(goal_id,user_id,added_by,added_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING';
    for (const memberId of input.memberIds) await db.run(addMember, id, memberId, user.id, at);
    const seq = await emitCreated(user, id, input, {parent, simulated: Boolean(body.simulated)});
    await touch([id, ...(parent ? [parent.id, ...ancestors(m, parent).map(a => a.id)] : [])], seq, [id]);
    if (input.alignId) await touch([input.alignId], seq);
    return {
      id,
      seq
    };
  }
  async function splitGoal(user, goalId, body) {
    const m = model();
    const parent = m.goals.get(goalId);
    requireCondition(parent && !parent.archived_at && canSee(user, parent), '目标不存在。', 404);
    requireCondition(canManage(user, parent, m) || parent.owner_id === user.id, '只有目标负责人或上级可以把它拆给成员。', 403);
    requireCondition(depthOf(m, parent) < MAX_DEPTH, `目标最多拆 ${MAX_DEPTH} 层。`);
    const items = Array.isArray(body.items) ? body.items : [];
    requireCondition(items.length > 0 && items.length <= 80, '一次可以拆给 1 到 80 位成员。');
    const existingOwners = new Set((m.kids.get(parent.id) || []).map(child => child.owner_id));
    const seen = new Set();
    const prepared = items.map(item => {
      const ownerId = Number(item.ownerId);
      activeUser(ownerId, '负责人');
      requireCondition(!seen.has(ownerId), '同一位成员在这次拆解里出现了两次。');
      seen.add(ownerId);
      requireCondition(!existingOwners.has(ownerId) || item.allowSecond === true, `${userById(ownerId).name} 已经负责这个目标下面的一项了，可以直接调整那一项。`);
      const kind = item.kind !== undefined ? String(item.kind) : parent.kind;
      requireCondition(['measure', 'action'].includes(kind), '目标类型无效。');
      const title = cleanText(item.title, 60) || `${userById(ownerId).name} · ${parent.title}`.slice(0, 60);
      let unit = '',
        target = null;
      if (kind === 'measure') {
        unit = item.unit !== undefined ? cleanText(item.unit, 8) : parent.unit;
        requireCondition(unit, '有数字的目标需要单位。');
        target = validNumber(item.target, '份额');
        requireCondition(target >= 0, '份额不能是负数。');
      }
      const alignMode = item.alignMode !== undefined ? String(item.alignMode) : parent.kind === 'measure' && (kind !== 'measure' || unit !== parent.unit) ? 'driver' : 'rollup';
      requireCondition(ALIGN_MODES.has(alignMode), '对齐方式无效。');
      if (parent.kind === 'measure' && alignMode === 'rollup') {
        requireCondition(kind === 'measure' && unit === parent.unit, '与上级单位不同或做完就行的子目标，将作为支撑指标或关键动作（不计入上级总额）。');
      }
      const challengeLevel = item.challengeLevel !== undefined ? String(item.challengeLevel) : parent.challenge_level || 'committed';
      requireCondition(CHALLENGE_LEVELS.has(challengeLevel), '目标属性无效。');
      return {
        ownerId,
        kind,
        unit,
        title,
        target,
        alignMode,
        challengeLevel,
        guardrail: cleanText(item.guardrail, 120),
        note: cleanText(item.note, 200)
      };
    });
    const at = now();
    const siblings = m.kids.get(parent.id) || [];
    let sort = siblings.length ? Math.max(...siblings.map(s => s.sort)) + 1 : 0;
    const ids = [];
    const insert = `INSERT INTO goals(id,parent_id,scope,kind,title,note,unit,target,align_mode,guardrail,challenge_level,start_date,end_date,owner_id,org_ids,created_by,created_at,updated_at,sort)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    for (const item of prepared) {
      const id = 'g-' + crypto.randomUUID();
      ids.push(id);
      await db.run(insert, id, parent.id, parent.scope, item.kind, item.title, item.note, item.unit, item.target, item.alignMode, item.guardrail, item.challengeLevel, parent.start_date, parent.end_date, item.ownerId, JSON.stringify(parent.orgIds), user.id, at, at, sort++);
    }
    const total = round4(prepared.filter(item => item.alignMode === 'rollup' && item.unit === parent.unit).reduce((sum, item) => sum + (item.target || 0), 0));
    const seq = await emit(user.id, 'goal.split', parent.id, null, {
      title: parent.title,
      count: prepared.length,
      ownerIds: prepared.map(p => p.ownerId),
      total,
      unit: parent.unit,
      childIds: ids
    });
    await touch([...ids, parent.id, ...ancestors(m, parent).map(a => a.id)], seq, ids);
    return {
      ids,
      seq
    };
  }
  async function updateGoal(user, goalId, body) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    requireCondition(body.version === goal.version, `这个目标刚刚被更新过，已为你载入最新内容，请再确认一次。`, 409);
    requireCondition(canEditMeta(user, goal, m), '只有负责人、创建人或上级可以修改这个目标。', 403);
    const coreFields = ['kind', 'unit', 'target', 'ownerId'];
    const touchesCore = coreFields.some(key => body[key] !== undefined && JSON.stringify(body[key]) !== JSON.stringify({
      kind: goal.kind,
      unit: goal.unit,
      target: goal.target,
      ownerId: goal.owner_id
    }[key]));
    if (touchesCore) requireCondition(canEditCore(user, goal, m), '目标值、单位和负责人由分配这个目标的人调整；你可以在进展里说明情况。', 403);
    const oldParent = goal.parent_id ? m.goals.get(goal.parent_id) : null;
    const oldAncestors = ancestors(m, goal);
    const subtree = descendants(m, goal);
    let nextParent = oldParent;
    let nextScope = goal.scope;
    let parentChanged = false;
    if (body.parentId !== undefined) {
      requireCondition(body.parentId === null || body.parentId === '' || typeof body.parentId === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(body.parentId), '目标上级编号无效。');
      const requestedParentId = body.parentId || null;
      parentChanged = requestedParentId !== (goal.parent_id || null);
      if (parentChanged || requestedParentId === null && body.scope !== undefined && body.scope !== goal.scope) {
        requireCondition(canEditCore(user, goal, m), '只有分配人、上级目标负责人或公司负责人可以调整目标所属路径。', 403);
        if (requestedParentId) {
          nextParent = m.goals.get(requestedParentId);
          requireCondition(nextParent && !nextParent.archived_at && canSee(user, nextParent), '目标上级不存在或你看不到它。', 404);
          const subtreeIds = new Set([goal.id, ...subtree.map(d => d.id)]);
          requireCondition(!subtreeIds.has(nextParent.id), '不能把目标移到它自己或它的下级目标下面。', 400);
          requireCondition(canAddChild(user, nextParent, m), '只有目标上级路径的负责人、协作者或上级可以把目标归入它下面。', 403);
          const height = subtreeHeight(m, goal);
          requireCondition(depthOf(m, nextParent) + height <= MAX_DEPTH, `移动后层级将超过 ${MAX_DEPTH} 层上限（含已归档下级共 ${height} 层）。`, 400);
          nextScope = nextParent.scope;
        } else {
          nextParent = null;
          const targetScope = body.scope !== undefined ? String(body.scope) : user.role === 'owner' && goal.scope === 'company' ? 'company' : 'personal';
          requireCondition(['company', 'personal'].includes(targetScope), '目标范围无效。');
          if (targetScope === 'company') {
            requireCondition(user.role === 'owner', '只有公司负责人可以将目标设为公司顶层目标；你可以转为个人自主目标或归入其他上级目标下。', 403);
          } else {
            const nextOwnerId = body.ownerId !== undefined ? Number(body.ownerId) : goal.owner_id;
            requireCondition(user.role === 'owner' || nextOwnerId === user.id || teamOf(user.id).team.has(nextOwnerId), '只能将自己或团队成员负责的目标转为独立自主目标。', 403);
          }
          nextScope = targetScope;
        }
      }
    }
    const input = normalizeGoalInput(user, body, goal, nextParent, m, nextScope);
    if (input.kind !== goal.kind) requireCondition(!(m.kids.get(goal.id) || []).length && !(await db.one('SELECT 1 FROM checkins WHERE goal_id=? AND value IS NOT NULL AND voided_at IS NULL', goal.id)), '已经有进展或子目标的目标不能切换类型。');
    const nextParentId = nextParent ? nextParent.id : null;
    const changes = {};
    const compare = {
      parentId: [goal.parent_id || null, nextParentId],
      scope: [goal.scope, input.scope],
      title: [goal.title, input.title],
      note: [goal.note, input.note],
      unit: [goal.unit, input.unit],
      target: [goal.target, input.target],
      alignMode: [goal.align_mode || 'rollup', input.alignMode],
      guardrail: [goal.guardrail || '', input.guardrail],
      challengeLevel: [goal.challenge_level || 'committed', input.challengeLevel],
      startDate: [goal.start_date, input.startDate],
      endDate: [goal.end_date, input.endDate],
      ownerId: [goal.owner_id, input.ownerId],
      kind: [goal.kind, input.kind],
      alignId: [goal.align_id, input.alignId],
      orgIds: [goal.orgIds, input.orgIds],
      memberIds: [goal.members, input.memberIds]
    };
    for (const [key, [oldVal, newVal]] of Object.entries(compare)) if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) changes[key] = [oldVal, newVal];
    if (!Object.keys(changes).length) return {
      id: goal.id,
      seq: currentSeq(),
      unchanged: true
    };
    let nextSort = goal.sort;
    if (parentChanged) {
      const nextSiblings = nextParent ? (m.kids.get(nextParent.id) || []).filter(s => s.id !== goal.id) : [];
      nextSort = nextSiblings.length ? Math.max(...nextSiblings.map(s => s.sort)) + 1 : 0;
    }
    const at = now();
    const updated = await db.run(`UPDATE goals SET parent_id=?,scope=?,sort=?,kind=?,title=?,note=?,unit=?,target=?,align_mode=?,guardrail=?,challenge_level=?,start_date=?,end_date=?,owner_id=?,org_ids=?,align_id=?,updated_at=?,version=version+1 WHERE id=? AND version=?`, nextParentId, input.scope, nextSort, input.kind, input.title, input.note, input.unit, input.target, input.alignMode, input.guardrail, input.challengeLevel, input.startDate, input.endDate, input.ownerId, JSON.stringify(input.orgIds), input.alignId, at, goal.id, body.version);
    requireCondition(updated.rowCount === 1, '目标已被其他同事修改，请载入最新内容后重试。', 409);
    if (input.scope !== goal.scope) {
      await db.run('WITH RECURSIVE sub AS (SELECT id FROM goals WHERE parent_id=? UNION ALL SELECT g.id FROM goals g JOIN sub s ON g.parent_id=s.id) UPDATE goals SET scope=?, align_id=NULL, updated_at=?, version=version+1 WHERE id IN (SELECT id FROM sub)', goal.id, input.scope, at);
    }
    if (changes.memberIds) {
      await db.run('DELETE FROM goal_members WHERE goal_id=?', goal.id);
      const add = 'INSERT INTO goal_members(goal_id,user_id,added_by,added_at) VALUES (?,?,?,?)';
      for (const id of input.memberIds) await db.run(add, goal.id, id, user.id, at);
    }
    const added = changes.memberIds ? input.memberIds.filter(id => !goal.members.includes(id)) : [];
    const summary = Object.fromEntries(Object.entries(changes).filter(([key]) => !['note', 'orgIds', ...(changes.parentId ? ['scope'] : [])].includes(key)));
    const seq = await emit(user.id, 'goal.updated', goal.id, null, {
      title: input.title,
      changes: summary,
      unit: input.unit,
      scope: input.scope,
      ...(changes.parentId ? {
        fromParentTitle: oldParent?.title || null,
        toParentTitle: nextParent?.title || null
      } : {}),
      ownerIds: [...(changes.ownerId ? [input.ownerId] : []), ...added]
    });
    const nextAncestors = nextParent ? [nextParent, ...ancestors(m, nextParent)] : [];
    const affected = [goal.id, ...oldAncestors.map(a => a.id), ...nextAncestors.map(a => a.id)];
    if (parentChanged || changes.scope || changes.ownerId || changes.memberIds) affected.push(...subtree.map(d => d.id));
    if (changes.alignId) affected.push(...[goal.align_id, input.alignId].filter(Boolean));
    await touch(affected, seq);
    let achievedSeq = null;
    if (parentChanged || changes.alignMode || changes.target || changes.unit) {
      db.context().previousModel = db.context().model;
      db.context().model = null;
      await prepareModel();
      const after = model();
      const freshGoal = after.goals.get(goal.id);
      for (const a of freshGoal ? ancestors(after, freshGoal) : []) {
        const prev = m.stats.get(a.id),
          next = after.stats.get(a.id);
        if (a.kind === 'measure' && a.target > 0 && prev && next && prev.value < a.target && next.value >= a.target - 1e-9) {
          achievedSeq = await emit(user.id, 'goal.achieved', a.id, goal.id, {
            title: a.title,
            total: next.value,
            target: a.target,
            unit: a.unit,
            via: input.title
          });
          await touch([a.id, ...ancestors(after, a).map(x => x.id)], achievedSeq);
        }
      }
    }
    return {
      id: goal.id,
      seq: achievedSeq || seq
    };
  }
  async function joinGoal(user, goalId, body) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    requireCondition(goal.scope === 'company', '自主目标由发起人邀请协作者。');
    requireCondition(goal.owner_id !== user.id, '你已经是这个目标的负责人。');
    const leave = body.leave === true;
    if (leave) {
      requireCondition(goal.members.includes(user.id), '你还没有加入这个目标。');
      await db.run('DELETE FROM goal_members WHERE goal_id=? AND user_id=?', goal.id, user.id);
    } else {
      requireCondition(!goal.members.includes(user.id), '你已经在协作者里了。');
      requireCondition(goal.members.length < 30, '这个目标的协作者已满 30 位。');
      await db.run('INSERT INTO goal_members(goal_id,user_id,added_by,added_at) VALUES (?,?,?,?)', goal.id, user.id, user.id, now());
    }
    await db.run('UPDATE goals SET version=version+1, updated_at=? WHERE id=?', now(), goal.id);
    const seq = await emit(user.id, leave ? 'member.left' : 'member.joined', goal.id, null, {
      title: goal.title
    });
    await touch([goal.id, ...ancestors(m, goal).map(a => a.id), ...descendants(m, goal).map(d => d.id)], seq);
    return {
      id: goal.id,
      seq
    };
  }
  async function setDone(user, goalId, body) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    requireCondition(isLinked(user, goal) || canEditMeta(user, goal, m), '只有负责人、协作者或上级可以标记完成。', 403);
    const done = body.done !== false;
    requireCondition(Boolean(goal.done_at) !== done, done ? '这个目标已经标记为完成了。' : '这个目标还没有标记完成。', 409);
    await db.run('UPDATE goals SET done_at=?, done_by=?, version=version+1, updated_at=? WHERE id=?', done ? now() : null, done ? user.id : null, now(), goal.id);
    const seq = await emit(user.id, done ? 'goal.done' : 'goal.reopened', goal.id, null, {
      title: goal.title,
      note: cleanText(body.note, 300)
    });
    await touch([goal.id, ...ancestors(m, goal).map(a => a.id)], seq);
    return {
      id: goal.id,
      seq
    };
  }
  async function archiveGoal(user, goalId, body) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    requireCondition(body.version === goal.version, '这个目标刚刚被更新过，请确认最新内容后再归档。', 409);
    requireCondition(canEditCore(user, goal, m), goal.scope === 'company' && !goal.parent_id ? '公司层面的目标只能由公司负责人归档。' : '只有分配这个目标的人或上级可以归档它。', 403);
    const subtree = [goal, ...descendants(m, goal)];
    const at = now();
    const statement = 'UPDATE goals SET archived_at=?, archived_by=?, archive_root=?, version=version+1 WHERE id=?';
    for (const g of subtree) await db.run(statement, at, user.id, goal.id, g.id);
    const seq = await emit(user.id, 'goal.archived', goal.id, null, {
      title: goal.title,
      count: subtree.length,
      reason: cleanText(body.reason, 200)
    });
    await touch([...subtree.map(g => g.id), ...ancestors(m, goal).map(a => a.id)], seq);
    return {
      id: goal.id,
      seq,
      count: subtree.length
    };
  }
  async function restoreGoal(user, goalId) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && goal.archived_at && goal.archive_root === goal.id, '只能恢复整组归档的最上层目标。', 404);
    if (goal.parent_id) {
      const parent = m.goals.get(goal.parent_id);
      requireCondition(parent && !parent.archived_at, '上级目标也已归档，请先恢复上级目标。', 409);
    }
    requireCondition(user.role === 'owner' || canEditCore(user, goal, m) && goal.archived_by === user.id || canManage(user, goal, m), '你没有恢复这个目标的权限。', 403);
    const rows = (await db.many('SELECT id FROM goals WHERE archive_root=?', goal.id)).map(r => r.id);
    await db.run('UPDATE goals SET archived_at=NULL, archived_by=NULL, archive_root=NULL, version=version+1 WHERE archive_root=?', goal.id);
    const seq = await emit(user.id, 'goal.restored', goal.id, null, {
      title: goal.title,
      count: rows.length
    });
    await touch([...rows, ...ancestors(m, goal).map(a => a.id)], seq);
    return {
      id: goal.id,
      seq
    };
  }
  async function archivedList(user) {
    const m = model();
    return await Promise.all([...m.goals.values()].filter(goal => goal.archived_at && goal.archive_root === goal.id && (user.role === 'owner' || goal.archived_by === user.id || canManage(user, goal, m))).sort((a, b) => b.archived_at.localeCompare(a.archived_at)).slice(0, 200).map(async goal => ({
      id: goal.id,
      title: goal.title,
      scope: goal.scope,
      ownerId: goal.owner_id,
      archivedAt: goal.archived_at,
      archivedBy: goal.archived_by,
      count: [...m.goals.values()].filter(item => item.archive_root === goal.id).length,
      parentTitle: goal.parent_id ? m.goals.get(goal.parent_id)?.title || '' : ''
    })));
  }
  async function createCheckin(user, goalId, body, { replaces = null } = {}) {
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在。', 404);
    const id = typeof body.id === 'string' && /^[a-z0-9-]{8,64}$/i.test(body.id) ? body.id : 'c-' + crypto.randomUUID();
    const duplicate = await db.one('SELECT author_id,goal_id FROM checkins WHERE id=?', id);
    if (duplicate) {
      const event = await db.one("SELECT payload FROM events WHERE type='checkin.created' AND ref_id=?", id);
      const duplicateReplaces = JSON.parse(event?.payload || '{}').replaces || null;
      requireCondition(duplicate.author_id === user.id && duplicate.goal_id === goal.id && duplicateReplaces === replaces, '记录编号重复。', 409);
      return {
        id,
        seq: currentSeq(),
        duplicate: true
      };
    }
    const hasValue = body.value !== undefined && body.value !== null && body.value !== '';
    const rawNote = typeof body.note === 'string' ? body.note : '';
    // 提及位置以输入框 UTF-16 下标为准，保留开头空格以免改变位置。
    const note = body.mentions?.length ? rawNote.slice(0, 300) : cleanText(body.note, 300);
    const mentions = validatedMentions(user, goal, body, note);
    const rawConfidence = body.confidence !== undefined && body.confidence !== null && body.confidence !== '' ? String(body.confidence) : null;
    requireCondition(!rawConfidence || CONFIDENCE_LEVELS.has(rawConfidence), '周度信心选项无效。');
    const blocker = cleanText(body.blocker, 200);
    const askUserId = body.askUserId !== undefined && body.askUserId !== null && body.askUserId !== '' ? Number(body.askUserId) : null;
    if (askUserId !== null) {
      requireCondition(Number.isSafeInteger(askUserId) && askUserId > 0, '求助对象编号无效。');
      const helper = activeUser(askUserId, '求助对象');
      requireCondition(helper.id !== user.id, '请选择其他同事作为求助对象。');
      requireCondition(canSee(helper, goal), '所选求助同事当前无法查看此目标，请先将其加为协作者或选择上级同事。', 400);
    }
    let signal = body.signal ? String(body.signal) : null;
    requireCondition(!signal || SIGNALS.has(signal), '“感觉怎么样”的选项无效。');
    if (!signal && (rawConfidence || blocker || askUserId)) {
      if (rawConfidence === 'low' || blocker || askUserId) signal = 'help';
      else if (rawConfidence === 'medium') signal = 'watch';
      else if (rawConfidence === 'high') signal = 'ok';
    }
    const hasState = Boolean(signal || rawConfidence || blocker || askUserId);
    const reply = body.replyTo === undefined || body.replyTo === null ? null : await effectiveComment(user, body.replyTo, goal.id);
    if (reply) requireCondition(!hasValue && !hasState, '回复评论时请只填写文字。');
    requireCondition(hasValue || note || hasState, '写一句话，或者填一个数字再提交。');
    const linked = isLinked(user, goal);
    if (hasValue || hasState) requireCondition(linked, '进展数字和状态由负责人和协作者更新；你可以留言支持。', 403);
    const t = today();
    const date = body.date || t;
    requireCondition(isDate(date), '日期格式不正确。');
    let value = null;
    if (hasValue) {
      requireCondition(goal.kind === 'measure', '“做完就行”的目标不用填数字，完成后点“标记完成”。');
      value = validNumber(body.value, '新增值');
      requireCondition(value !== 0 || note || hasState, '新增值为 0 时，写一句说明吧。');
      requireCondition(date >= goal.start_date && date <= goal.end_date, `日期需要在目标周期内（${goal.start_date} 至 ${goal.end_date}）。`);
      requireCondition(date <= t, '不能记录未来日期的进展。');
      if (value < 0) requireCondition(note, '冲减或退款请写一句原因，方便以后核对。');
      const own = Number((await db.one('SELECT COALESCE(SUM(value),0) AS s FROM checkins WHERE goal_id=? AND voided_at IS NULL AND value IS NOT NULL', goal.id)).s);
      requireCondition(own + value >= -1e-7, '冲减后这个目标自己的累计会变成负数，请检查数字。');
    } else requireCondition(date <= t, '不能记录未来日期。');
    const before = m.stats.get(goal.id);
    await db.run('INSERT INTO checkins(id,goal_id,author_id,date,value,note,signal,confidence,blocker,ask_uid,created_at,simulated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', id, goal.id, user.id, date, value, note, signal, rawConfidence, blocker, askUserId, now(), body.simulated ? 1 : 0);
    const total = goal.kind === 'measure' && value !== null ? round4((before?.value || 0) + value) : before?.value ?? null;
    const completion = goal.kind === 'measure' && goal.target > 0 && total !== null ? round4(total / goal.target) : null;
    const seq = await emit(user.id, 'checkin.created', goal.id, id, {
      title: goal.title,
      value,
      unit: goal.unit,
      note,
      signal,
      total,
      target: goal.target,
      completion,
      comment: !hasValue && !hasState,
      simulated: Boolean(body.simulated),
      mentions,
      replyTo: reply?.seq || null,
      ...(rawConfidence ? { confidence: rawConfidence } : {}),
      ...(blocker ? { blocker } : {}),
      ...(askUserId ? { askUserId } : {}),
      ...(replaces ? { replaces } : {})
    });
    const mentionedSet = new Set(mentions.map(item => item.userId));
    for (const userId of mentionedSet) await addNotification(userId, user.id, 'mention', seq, reply?.seq || null);
    if (reply && !mentionedSet.has(reply.actor_id)) await addNotification(reply.actor_id, user.id, 'reply', seq, reply.seq);
    if (askUserId && !mentionedSet.has(askUserId)) await addNotification(askUserId, user.id, 'help_request', seq, null);
    if ((rawConfidence === 'low' || blocker) && !body.simulated) {
      const parentOwner = goal.parent_id ? m.goals.get(goal.parent_id)?.owner_id : null;
      const escalateTo = goal.owner_id !== user.id ? goal.owner_id : parentOwner && parentOwner !== user.id ? parentOwner : user.manager_id;
      if (escalateTo && escalateTo !== askUserId && !mentionedSet.has(escalateTo)) {
        const candidate = userById(escalateTo);
        if (candidate?.active && canSee(candidate, goal)) await addNotification(escalateTo, user.id, 'help_request', seq, null);
      }
    }
    const affected = [goal.id, ...ancestors(m, goal).map(a => a.id)];
    await touch(affected, seq);
    // 刚好越过 100% 时发一条“达成”喜报
    let achievedSeq = null;
    if (goal.kind === 'measure' && goal.target > 0 && before && before.value < goal.target && total >= goal.target - 1e-9) {
      achievedSeq = await emit(user.id, 'goal.achieved', goal.id, id, {
        title: goal.title,
        total,
        target: goal.target,
        unit: goal.unit,
        simulated: Boolean(body.simulated)
      });
      await touch(affected, achievedSeq);
    }
    // 上级目标被这笔进展带过 100% 时也报喜
    db.context().previousModel = db.context().model;
    db.context().model = null;
    await prepareModel();
    const after = model();
    for (const a of ancestors(m, goal)) {
      const prev = m.stats.get(a.id),
        next = after.stats.get(a.id);
      if (a.kind === 'measure' && a.target > 0 && prev && next && prev.value < a.target && next.value >= a.target - 1e-9) {
        achievedSeq = await emit(user.id, 'goal.achieved', a.id, id, {
          title: a.title,
          total: next.value,
          target: a.target,
          unit: a.unit,
          via: goal.title,
          simulated: Boolean(body.simulated)
        });
        await touch([a.id, ...ancestors(after, a).map(x => x.id)], achievedSeq);
      }
    }
    return {
      id,
      seq: achievedSeq || seq
    };
  }
  // 已归档的记录只向原作者保留状态提示；活动目标先检查可见范围，再检查记录归属。
  function ownCheckinGoal(user, row) {
    requireCondition(row, '记录不存在。', 404);
    const goal = model().goals.get(row.goal_id);
    requireCondition(goal, '记录不存在。', 404);
    if (goal.archived_at) {
      requireCondition(row.author_id === user.id, '记录不存在。', 404);
      fail(409, '这条记录所在的目标已归档。');
    }
    requireCondition(canSee(user, goal), '记录不存在。', 404);
    requireCondition(row.author_id === user.id, '只能操作自己写的记录。', 403);
    return goal;
  }
  async function rewriteCheckin(user, checkinId, body) {
    const row = await db.one('SELECT * FROM checkins WHERE id=?', checkinId);
    const goal = ownCheckinGoal(user, row);
    const event = await db.one("SELECT payload FROM events WHERE type='checkin.created' AND ref_id=?", row.id);
    const payload = JSON.parse(event?.payload || '{}');
    requireCondition(row.value === null && !row.signal && !row.confidence && !row.blocker && payload.comment === true, '只有纯文字评论和回复可以修改重发。', 400);
    requireCondition(typeof body.id === 'string' && /^[a-z0-9-]{8,64}$/i.test(body.id) && body.id !== row.id, '请为重发的评论使用一个新的记录编号。');
    const input = { id: body.id, note: body.note, mentions: body.mentions, replyTo: payload.replyTo || null };
    const duplicate = await db.one('SELECT id FROM checkins WHERE id=?', body.id);
    if (duplicate) {
      // 同一来源和作者的网络重试直接复用已有新流水，不能再次撤回旧记录或重复通知。
      const result = await createCheckin(user, goal.id, input, { replaces: row.id });
      return { ...result, rewrittenFrom: row.id };
    }
    // 此函数仅由 mutate() 调用：后续校验或写入失败时，撤回标记、事件和通知一起回滚。
    if (!row.voided_at) await voidCheckin(user, row.id, { reason: '修改后重发' });
    const result = await createCheckin(user, goal.id, input, { replaces: row.id });
    return { ...result, rewrittenFrom: row.id };
  }
  async function voidCheckin(user, checkinId, body) {
    const m = model();
    const row = await db.one('SELECT * FROM checkins WHERE id=?', checkinId);
    const goal = ownCheckinGoal(user, row);
    const restore = body.restore === true;
    requireCondition(Boolean(row.voided_at) === restore, restore ? '这条记录本来就有效。' : '这条记录已经撤回了。', 409);
    if (row.value !== null) {
      const own = Number((await db.one('SELECT COALESCE(SUM(value),0) AS s FROM checkins WHERE goal_id=? AND voided_at IS NULL AND value IS NOT NULL', goal.id)).s);
      const next = restore ? own + row.value : own - row.value;
      requireCondition(next >= -1e-7, restore ? '恢复后累计会变成负数，请先恢复对应的原始记录。' : '撤回后累计会变成负数，请先撤回对应的冲减记录。');
    }
    if (restore) await db.run('UPDATE checkins SET voided_at=NULL, voided_by=NULL, void_reason=NULL WHERE id=?', row.id);else await db.run('UPDATE checkins SET voided_at=?, voided_by=?, void_reason=? WHERE id=?', now(), user.id, cleanText(body.reason, 200), row.id);
    await db.run("UPDATE events SET payload=jsonb_set(payload,'{voided}',?::jsonb) WHERE type='checkin.created' AND ref_id=?", restore ? 'false' : 'true', row.id);
    const seq = await emit(user.id, restore ? 'checkin.restored' : 'checkin.voided', goal.id, row.id, {
      title: goal.title,
      value: row.value,
      unit: goal.unit
    });
    await touch([goal.id, ...ancestors(m, goal).map(a => a.id)], seq);
    return {
      id: row.id,
      seq
    };
  }
  // ---------- 协作贡献确认 ----------
  async function recognizeCheckin(user, checkinId, body = {}) {
    const m = model();
    const row = await db.one('SELECT * FROM checkins WHERE id=?', checkinId);
    const goal = row && m.goals.get(row.goal_id);
    requireCondition(row && !row.voided_at && goal && !goal.archived_at && canSee(user, goal), '这条进展记录不存在或已撤回。', 404);
    const event = await db.one("SELECT * FROM events WHERE type='checkin.created' AND ref_id=?", row.id);
    requireCondition(event, '动态记录不存在。', 404);
    requireCondition(goal.owner_id === user.id || canManage(user, goal, m), '只有目标负责人或上级可以确认协作贡献。', 403);
    requireCondition(row.author_id !== user.id, '请由目标负责人或上级确认你的协作贡献。', 400);
    const cancel = body.cancel === true;
    if (!cancel) {
      const payload = JSON.parse(event.payload || '{}');
      requireCondition(payload.comment !== true && (row.value !== null || row.signal || row.confidence || row.blocker), '只有有效的进展记录可以确认协作贡献。');
      requireCondition(row.author_id !== goal.owner_id, '只有协作者的进展可以确认协作贡献，负责人的进展已计入其负责目标。');
    }
    const note = cleanText(body.note, 120);
    if (cancel) {
      await db.run('DELETE FROM checkin_recognitions WHERE checkin_id=?', row.id);
      await db.run("UPDATE notifications SET inactive=1 WHERE kind='recognition' AND event_seq=? AND inactive=0", event.seq);
      await db.run("UPDATE events SET payload = payload - 'recognizedBy' - 'recognizedNote' - 'recognizedAt' WHERE seq=?", event.seq);
    } else {
      const at = now();
      await db.run('INSERT INTO checkin_recognitions(checkin_id,goal_id,author_id,recognized_by,note,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(checkin_id) DO UPDATE SET recognized_by=excluded.recognized_by, note=excluded.note, created_at=excluded.created_at', row.id, goal.id, row.author_id, user.id, note, at);
      await db.run("UPDATE notifications SET inactive=1 WHERE kind='recognition' AND event_seq=? AND actor_id<>? AND inactive=0", event.seq, user.id);
      await addNotification(row.author_id, user.id, 'recognition', event.seq, null, null);
      const patch = JSON.stringify({ recognizedBy: user.id, recognizedNote: note, recognizedAt: at });
      await db.run("UPDATE events SET payload = COALESCE(payload, '{}'::jsonb) || ?::jsonb WHERE seq=?", patch, event.seq);
    }
    const seq = await emit(user.id, 'checkin.recognized', goal.id, row.id, {
      checkinId: row.id,
      eventSeq: event.seq,
      authorId: row.author_id,
      cancel
    });
    return {
      checkinId: row.id,
      eventSeq: event.seq,
      recognizedBy: cancel ? null : user.id,
      recognizedNote: cancel ? '' : note,
      seq
    };
  }

  // ---------- 受控权限「周期成果快照（Impact Snapshot）」 ----------
  function canAccessReview(actor, targetId) {
    if (actor.role === 'system_admin') return false;
    return actor.id === targetId || actor.role === 'owner' || teamOf(actor.id).team.has(targetId);
  }
  function canCalibrateReview(actor, targetId) {
    if (actor.role === 'system_admin') return false;
    return actor.role === 'owner' || teamOf(actor.id).team.has(targetId);
  }
  async function periodSnapshot(user, targetUserId, { month = null } = {}) {
    const target = userById(Number(targetUserId));
    requireCondition(target, '成员不存在。', 404);
    requireCondition(canAccessReview(user, target.id), '周期成果快照仅本人、汇报线上级、所辖部门负责人和公司负责人可见。', 403);
    const day = today();
    const period = month || day.slice(0, 7);
    const range = selectedMonthRange(period);
    const m = model();
    const { visible } = visibility(user);
    const inPeriod = [...m.goals.values()].filter(g => visible.get(g.id) === 'own' && isLinked(target, g) && goalInMonth(g, range));
    const serializeSnapGoal = g => {
      const st = m.stats.get(g.id);
      return {
        id: g.id,
        title: g.title,
        scope: g.scope,
        kind: g.kind,
        unit: g.unit,
        target: g.target,
        alignMode: g.align_mode || 'rollup',
        guardrail: g.guardrail || '',
        challengeLevel: g.challenge_level || 'committed',
        value: st?.value ?? null,
        completion: st?.completion ?? null,
        status: st?.status || 'ok',
        confidence: st?.confidence || null,
        blocker: st?.blocker || ''
      };
    };
    const owned = inPeriod.filter(g => g.owner_id === target.id);
    const committedGoals = owned.filter(g => g.scope === 'company' && (g.challenge_level || 'committed') === 'committed').map(serializeSnapGoal);
    const stretchGoals = owned.filter(g => (g.challenge_level || 'committed') === 'stretch').map(serializeSnapGoal);
    const personalGoals = owned.filter(g => g.scope === 'personal' && (g.challenge_level || 'committed') !== 'stretch').map(serializeSnapGoal);
    const collabGoalsRaw = inPeriod.filter(g => g.members.includes(target.id));
    const allowedGoalIds = inPeriod.map(g => g.id);
    const authoredRows = allowedGoalIds.length ? await db.many(`SELECT c.goal_id, c.date, c.value, c.note AS checkin_note,
        r.checkin_id, r.recognized_by, r.note, r.created_at
      FROM checkins c
      JOIN goals g ON g.id=c.goal_id
      LEFT JOIN checkin_recognitions r ON r.checkin_id=c.id
      WHERE c.author_id=? AND c.voided_at IS NULL AND c.goal_id=ANY(?::text[])
        AND c.date BETWEEN ? AND ? AND c.date BETWEEN g.start_date AND g.end_date AND c.date<=?
        AND (c.value IS NOT NULL OR c.signal IS NOT NULL OR c.confidence IS NOT NULL OR c.blocker <> '' OR c.ask_uid IS NOT NULL)
      ORDER BY r.created_at DESC NULLS LAST`, target.id, allowedGoalIds, range[0], range[1], day) : [];
    const recognitionRows = authoredRows.filter(row => row.checkin_id != null);
    const recByGoal = new Map();
    for (const r of recognitionRows) recByGoal.set(r.goal_id, (recByGoal.get(r.goal_id) || 0) + 1);
    const collaborations = collabGoalsRaw.map(g => {
      const entries = authoredRows.filter(row => row.goal_id === g.id);
      const sum = g.kind === 'measure' ? round4(entries.reduce((acc, row) => acc + (Number(row.value) || 0), 0)) : null;
      return {
        id: g.id,
        title: g.title,
        ownerId: g.owner_id,
        ownerName: userById(g.owner_id)?.name || '',
        kind: g.kind,
        unit: g.unit,
        checkins: entries.length,
        contributedValue: sum,
        recognizedCount: recByGoal.get(g.id) || 0,
        status: m.stats.get(g.id)?.status || 'ok'
      };
    });
    const recognitions = recognitionRows.map(r => {
      const g = m.goals.get(r.goal_id);
      return {
        checkinId: r.checkin_id,
        goalId: r.goal_id,
        goalTitle: g?.title || '',
        unit: g?.unit || '',
        value: r.value,
        checkinNote: r.checkin_note || '',
        date: r.date,
        recognizedBy: r.recognized_by,
        recognizedByName: userById(r.recognized_by)?.name || '',
        note: r.note || '',
        createdAt: r.created_at
      };
    });
    const avgOf = list => list.length ? round4(list.reduce((s, item) => s + Math.min(1.5, item.completion ?? 0), 0) / list.length) : null;
    const saved = await db.one('SELECT * FROM period_reviews WHERE user_id=? AND period=?', target.id, period);
    const deptName = target.department_id === null ? '公司直属' : allDepartments().find(d => d.id === target.department_id)?.name || '未分配部门';
    return {
      period,
      person: {
        id: target.id,
        name: target.name,
        title: target.title || '',
        dept: deptName
      },
      perms: {
        selfEdit: user.id === target.id,
        calibrate: canCalibrateReview(user, target.id)
      },
      summary: {
        committedGoals,
        stretchGoals,
        personalGoals,
        collaborations,
        recognitions,
        metrics: {
          committedCount: committedGoals.length,
          committedAvgCompletion: avgOf(committedGoals),
          doneCount: owned.filter(g => m.stats.get(g.id)?.status === 'done').length,
          stretchCount: stretchGoals.length,
          stretchAvgCompletion: avgOf(stretchGoals),
          collabGoalCount: collaborations.length,
          checkinCount: authoredRows.length,
          recognizedCount: recognitions.length
        }
      },
      review: saved ? {
        period: saved.period,
        selfBreakthrough: saved.self_breakthrough || '',
        selfCollaboration: saved.self_collaboration || '',
        selfNext: saved.self_next || '',
        selfSubmittedAt: saved.self_submitted_at || null,
        reviewerId: saved.reviewer_id || null,
        reviewerName: saved.reviewer_id ? userById(saved.reviewer_id)?.name || '' : '',
        calibrationTier: saved.calibration_tier || '',
        reviewerComment: saved.reviewer_comment || '',
        calibratedAt: saved.calibrated_at || null,
        updatedAt: saved.updated_at,
        version: saved.version
      } : {
        period,
        selfBreakthrough: '',
        selfCollaboration: '',
        selfNext: '',
        selfSubmittedAt: null,
        reviewerId: null,
        reviewerName: '',
        calibrationTier: '',
        reviewerComment: '',
        calibratedAt: null,
        updatedAt: null,
        version: 0
      }
    };
  }
  async function savePeriodReview(user, targetUserId, body = {}) {
    const target = userById(Number(targetUserId));
    requireCondition(target, '成员不存在。', 404);
    const isSelf = user.id === target.id && user.role !== 'system_admin';
    const canCalibrate = canCalibrateReview(user, target.id);
    requireCondition(isSelf || canCalibrate, '没有权限编辑该成员的周期成果快照。', 403);
    const period = body.period || today().slice(0, 7);
    selectedMonthRange(period);
    const touchesSelf = ['selfBreakthrough', 'selfCollaboration', 'selfNext'].some(key => body[key] !== undefined);
    const touchesCalibration = ['calibrationTier', 'reviewerComment'].some(key => body[key] !== undefined);
    requireCondition(touchesSelf || touchesCalibration, '请填写自评或上级校准内容。');
    if (touchesSelf) requireCondition(user.id === target.id, '自评三问仅本人可填写或修改。', 403);
    if (touchesCalibration) requireCondition(canCalibrate, '校准档位与评语仅汇报线上级或公司负责人可填写。', 403);
    requireCondition(Number.isSafeInteger(body.version) && body.version >= 0, '请携带当前周期复盘的版本；首次填写使用版本 0。');
    const existing = await db.one('SELECT * FROM period_reviews WHERE user_id=? AND period=?', target.id, period);
    requireCondition(body.version === (existing?.version || 0), '该周期复盘刚刚被更新过，请刷新后重试。', 409);
    const selfBreakthrough = body.selfBreakthrough !== undefined ? cleanText(body.selfBreakthrough, 600) : existing?.self_breakthrough || '';
    const selfCollaboration = body.selfCollaboration !== undefined ? cleanText(body.selfCollaboration, 600) : existing?.self_collaboration || '';
    const selfNext = body.selfNext !== undefined ? cleanText(body.selfNext, 600) : existing?.self_next || '';
    const calibrationTier = body.calibrationTier !== undefined ? String(body.calibrationTier) : existing?.calibration_tier || '';
    requireCondition(CALIBRATION_TIERS.has(calibrationTier), '校准档位无效。');
    const reviewerComment = body.reviewerComment !== undefined ? cleanText(body.reviewerComment, 600) : existing?.reviewer_comment || '';
    const at = now();
    const selfSubmittedAt = touchesSelf ? at : existing?.self_submitted_at || null;
    const reviewerId = touchesCalibration ? user.id : existing?.reviewer_id || null;
    const calibratedAt = touchesCalibration ? at : existing?.calibrated_at || null;
    if (existing) {
      await db.run(`UPDATE period_reviews SET self_breakthrough=?, self_collaboration=?, self_next=?, self_submitted_at=?, reviewer_id=?, calibration_tier=?, reviewer_comment=?, calibrated_at=?, updated_at=?, version=version+1 WHERE id=?`,
        selfBreakthrough, selfCollaboration, selfNext, selfSubmittedAt, reviewerId, calibrationTier, reviewerComment, calibratedAt, at, existing.id);
    } else {
      await db.run(`INSERT INTO period_reviews(id,user_id,period,self_breakthrough,self_collaboration,self_next,self_submitted_at,reviewer_id,calibration_tier,reviewer_comment,calibrated_at,updated_at,version)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)`, 'pr-' + crypto.randomUUID(), target.id, period, selfBreakthrough, selfCollaboration, selfNext, selfSubmittedAt, reviewerId, calibrationTier, reviewerComment, calibratedAt, at);
    }
    await emit(user.id, 'review.saved', null, null, { targetId: target.id, period, version: (existing?.version || 0) + 1 });
    return periodSnapshot(user, target.id, { month: period });
  }

  async function myCheckins(user, {
    before = null,
    limit = 30,
    month = null
  } = {}) {
    const range = selectedMonthRange(month);
    const m = model();
    const allowed = new Set(visibility(user).visible.keys());
    // 归档记录沿用归档列表的授权；记录作者身份本身不扩大目标的查看范围。
    for (const goal of m.goals.values()) if (goal.archived_at && (user.role === 'owner' || goal.archived_by === user.id || canManage(user, goal, m))) allowed.add(goal.id);
    const clauses = ['author_id=?', 'goal_id=ANY(?::text[])'];
    const params = [user.id, [...allowed]];
    if (before) { clauses.push('created_at < ?'); params.push(before); }
    // 按目标权限和周期过滤后再分页，补记的日期和提交时间都不改变目标所属月份。
    if (range) { clauses.push('goal_id IN (SELECT id FROM goals WHERE start_date<=? AND end_date>=?)'); params.push(range[1], range[0]); }
    const rows = await db.many(`SELECT * FROM checkins WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, ...params, Math.min(100, Number(limit) || 30));
    const recMap = new Map();
    if (rows.length) {
      for (const r of await db.many('SELECT checkin_id, recognized_by, note FROM checkin_recognitions WHERE checkin_id=ANY(?::text[])', rows.map(x => x.id))) {
        recMap.set(r.checkin_id, { by: r.recognized_by, note: r.note || '' });
      }
    }
    return {
      items: rows.map(row => ({
        id: row.id,
        goalId: row.goal_id,
        goalTitle: m.goals.get(row.goal_id)?.title || '',
        unit: m.goals.get(row.goal_id)?.unit || '',
        archived: Boolean(m.goals.get(row.goal_id)?.archived_at),
        date: row.date,
        value: row.value,
        note: row.note,
        signal: row.signal,
        confidence: row.confidence || null,
        blocker: row.blocker || '',
        recognized: recMap.get(row.id) || null,
        createdAt: row.created_at,
        voided: Boolean(row.voided_at)
      })),
      next: rows.length ? rows[rows.length - 1].created_at : null
    };
  }
  function rollupIdsFor(goal, tree) {
    const ids = new Set();
    if (goal.kind !== 'measure') return ids;
    ids.add(goal.id);
    for (const node of tree) {
      if (ids.has(node.parent_id) && node.kind === 'measure' && node.unit === goal.unit && node.align_mode !== 'driver') ids.add(node.id);
    }
    return ids;
  }
  async function goalDetail(user, goalId, { month = null } = {}) {
    const range = selectedMonthRange(month);
    const m = model();
    const goal = m.goals.get(goalId);
    requireCondition(goal && !goal.archived_at && canSee(user, goal), '目标不存在或没有查看权限。', 404);
    const {
      visible
    } = visibility(user);
    // 谁在这个目标下面做了什么：
    //   value  = 此人亲手记录的同单位进展（按记录人，不重复计算汇总值）
    //   target = 此人负责的份额（上一层不是他自己的同单位目标；他自己再往下拆的部分不重复计入）
    //   goals/risk/help/stale = 此人关联的末端目标数与风险数
    const contributions = new Map();
    const entry = id => {
      if (!contributions.has(id)) contributions.set(id, {
        userId: id,
        goals: 0,
        value: 0,
        target: 0,
        risk: 0,
        help: 0,
        stale: 0,
        lastDate: null
      });
      return contributions.get(id);
    };
    const tree = [goal, ...descendants(m, goal)];
    const nodes = tree.filter(node => goalInMonth(node, range));
    const shown = nodes.filter(node => visible.get(node.id) === 'own');
    const hiddenLeaves = nodes.filter(node => visible.get(node.id) !== 'own' && !(m.kids.get(node.id) || []).length).length;
    const measured = goal.kind === 'measure';
    const rollupIds = rollupIdsFor(goal, tree);
    const measureNodes = shown.filter(node => rollupIds.has(node.id));
    const t = today();
    const factIds = tree.filter(node => visible.get(node.id) === 'own' && (!measured || rollupIds.has(node.id))).map(node => node.id);
    const validProgress = measured ? 'value IS NOT NULL' : "(value IS NOT NULL OR signal IS NOT NULL OR confidence IS NOT NULL OR blocker <> '' OR ask_uid IS NOT NULL)";
    const rows = await db.many(`SELECT CASE WHEN date BETWEEN ? AND ? THEN to_char(date, 'YYYY-MM') END AS month,
        SUM(value) AS value, COUNT(*) AS records
      FROM checkins WHERE goal_id=ANY(?::text[]) AND voided_at IS NULL AND date<=? AND ${validProgress}
      GROUP BY 1`, goal.start_date, goal.end_date, factIds, t);
    const byMonth = new Map(rows.map(row => [row.month, row]));
    const factsFor = key => {
      const row = byMonth.get(key);
      return { value: measured ? round4(row?.value ?? 0) : null, records: row?.records ?? 0 };
    };
    const monthlyFacts = [];
    const cursor = new Date(goal.start_date);
    cursor.setUTCDate(1);
    while (cursor <= Date.parse(goal.end_date)) {
      const month = cursor.toISOString().slice(0, 7);
      monthlyFacts.push({ month, ...factsFor(month) });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    if (measureNodes.length) {
      const marks = measureNodes.map(() => '?').join(',');
      for (const row of await db.many(`SELECT author_id, SUM(value) AS v, MAX(date) AS last_date FROM checkins WHERE voided_at IS NULL AND value IS NOT NULL AND date<=? AND goal_id IN (${marks}) GROUP BY author_id`, t, ...measureNodes.map(n => n.id))) {
        const c = entry(row.author_id);
        c.value += Number(row.v) || 0;
        c.lastDate = row.last_date;
      }
      for (const node of measureNodes) {
        const parent = node.parent_id ? m.goals.get(node.parent_id) : null;
        if (node.id === goal.id) continue;
        if (!parent || parent.owner_id !== node.owner_id) entry(node.owner_id).target += node.target || 0;
      }
    }
    for (const node of shown) {
      if ((m.kids.get(node.id) || []).length) continue;
      const stat = m.stats.get(node.id);
      for (const id of new Set([node.owner_id, ...node.members])) {
        const c = entry(id);
        c.goals += 1;
        if (stat.status === 'risk') c.risk += 1;
        if (stat.blocked && stat.status !== 'done') c.help += 1;
        if (stat.stale) c.stale += 1;
        if (stat.ownLast && (!c.lastDate || stat.ownLast > c.lastDate)) c.lastDate = stat.ownLast;
      }
    }
    const aligned = [...m.goals.values()].filter(g => g.align_id === goal.id && !g.archived_at && canSee(user, g) && goalInMonth(g, range)).map(g => g.id);
    return {
      goal: publicGoal(user, goal, m, visible.get(goal.id)),
      relatedCycles: await relatedCycles(user, goal),
      monthlyFacts,
      outsidePeriod: factsFor(null),
      monthlyFactsPartial: visible.get(goal.id) !== 'own',
      contributions: [...contributions.values()].map(c => ({
        ...c,
        value: round4(c.value),
        target: round4(c.target)
      })).sort((x, y) => y.value - x.value || y.goals - x.goals),
      aligned,
      hiddenLeaves
    };
  }
  async function toggleCheer(user, seq) {
    const event = await db.one('SELECT * FROM events WHERE seq=?', Number(seq));
    requireCondition(event && event.goal_id && canSee(user, model().goals.get(event.goal_id) || {}), '这条动态不存在。', 404);
    const existing = await db.one('SELECT 1 FROM cheers WHERE event_seq=? AND user_id=?', event.seq, user.id);
    if (existing) await db.run('DELETE FROM cheers WHERE event_seq=? AND user_id=?', event.seq, user.id);else await db.run('INSERT INTO cheers(event_seq,user_id,created_at) VALUES (?,?,?)', event.seq, user.id, now());
    const count = (await db.one('SELECT COUNT(*) AS n FROM cheers WHERE event_seq=?', event.seq)).n;
    return {
      seq: event.seq,
      count,
      cheered: !existing,
      actorId: event.actor_id
    };
  }

  // ---------- 通讯录汇报关系 ----------
  async function applyDirectoryManagers(user) {
    requireCondition(require('./permissions.cjs').can(user, 'directory.import'), '没有批量设置汇报关系的权限。', 403);
    let changed = 0;
    const parents = new Map(allUsers().map(u => [u.id, u.manager_id]));
    for (const profile of await db.many('SELECT user_id, direct_manager_id FROM directory_profiles WHERE direct_manager_id IS NOT NULL')) {
      const target = userById(profile.user_id), manager = userById(profile.direct_manager_id);
      if (!target?.active || !manager?.active || parents.get(target.id) || user.role !== 'owner' && target.role !== 'member') continue;
      let cycle = false; const seen = new Set();
      for (let cursor = manager.id; cursor; cursor = parents.get(cursor)) { if (cursor === target.id || seen.has(cursor)) { cycle = true; break; } seen.add(cursor); }
      if (cycle) continue;
      changed += Number((await db.run('UPDATE users SET manager_id=?,version=version+1 WHERE id=? AND manager_id IS NULL', manager.id, target.id)).rowCount);
      parents.set(target.id, manager.id);
    }
    const seq = await emit(user.id, 'org.changed', null, null, {
      directoryManagers: changed
    });
    return {
      changed,
      seq
    };
  }

  // ---------- 在途目标查询与批量/按需交接 ----------
  async function ownedCounts() {
    const out = new Map();
    for (const row of await db.many('SELECT owner_id, COUNT(*) AS n FROM goals WHERE archived_at IS NULL GROUP BY owner_id')) out.set(row.owner_id, row.n);
    return out;
  }
  async function openGoalsForUser(user, fromId) {
    requireCondition(user.role === 'owner', '只有公司负责人可以查看并交接成员名下目标。', 403);
    const from = userById(fromId);
    requireCondition(from, '成员不存在。', 404);
    const m = model();
    const allOwned = [...m.goals.values()].filter(g => g.owner_id === from.id);
    const unarchived = allOwned.filter(g => !g.archived_at);
    const inProgress = unarchived.filter(g => m.stats.get(g.id)?.status !== 'done').map(g => {
      const st = m.stats.get(g.id);
      return {
        id: g.id,
        title: g.title,
        scope: g.scope,
        kind: g.kind,
        unit: g.unit,
        target: g.target,
        value: st?.value ?? null,
        completion: st?.completion ?? null,
        status: st?.status || 'ok',
        startDate: g.start_date,
        endDate: g.end_date,
        parentTitle: g.parent_id ? m.goals.get(g.parent_id)?.title || '' : ''
      };
    });
    return {
      user: {
        id: from.id,
        name: from.name,
        active: Boolean(from.active),
        departmentId: from.department_id
      },
      openGoals: inProgress,
      doneCount: unarchived.length - inProgress.length,
      archivedCount: allOwned.length - unarchived.length
    };
  }
  async function handoverGoals(user, fromId, body) {
    requireCondition(user.role === 'owner', '只有公司负责人可以交接目标。', 403);
    const from = userById(fromId);
    requireCondition(from, '成员不存在。', 404);
    const to = userById(Number(body.toId));
    requireCondition(to && to.active, '接手的人需要是在职成员。');
    requireCondition(to.id !== from.id, '请选择另一位成员接手。');
    const m = model();
    let ids;
    if (Array.isArray(body.goalIds)) {
      const requested = new Set(body.goalIds.map(String));
      requireCondition(requested.size > 0 && requested.size <= 200, '请选择需要移交的目标。');
      ids = (await db.many('SELECT id FROM goals WHERE owner_id=? AND id=ANY(?::text[])', from.id, [...requested])).map(r => r.id);
      requireCondition(ids.length, '所选目标已不在该成员名下。', 409);
    } else if (body.onlyOpen === true) {
      ids = [...m.goals.values()].filter(g => g.owner_id === from.id && !g.archived_at && m.stats.get(g.id)?.status !== 'done').map(g => g.id);
      requireCondition(ids.length, `${from.name} 名下没有需要移交的在途目标。`, 409);
    } else {
      ids = (await db.many('SELECT id FROM goals WHERE owner_id=?', from.id)).map(row => row.id);
      requireCondition(ids.length, `${from.name} 名下已经没有需要交接的目标。`, 409);
    }
    const open = ids.filter(id => !m.goals.get(id)?.archived_at).length;
    const at = now();
    await db.run('UPDATE goals SET owner_id=?, updated_at=?, version=version+1 WHERE id=ANY(?::text[])', to.id, at, ids);
    await db.run('DELETE FROM goal_members WHERE goal_id=ANY(?::text[]) AND user_id=?', ids, to.id);
    const seq = await emit(user.id, 'org.changed', null, null, {
      action: 'goal.handover',
      from: from.id,
      to: to.id,
      count: ids.length,
      selective: Boolean(Array.isArray(body.goalIds) || body.onlyOpen === true)
    });
    await touch(ids, seq);
    return {
      count: ids.length,
      open,
      seq
    };
  }
  function invalidate() {
    sharedCache = null;
    if (db.context()) db.context().model = null;
  }
  return {
    commit: context => { if (context.model) sharedCache = context.model; },
    settings,
    saveSettings,
    emit,
    currentSeq,
    model,
    prepareModel,
    invalidate,
    teamOf,
    roleOf,
    visibility,
    canSee,
    bootstrap,
    delta,
    eventsFor,
    mentionCandidates,
    notificationsFor,
    readNotification,
    setReaction,
    createGoal,
    reuseGoal,
    splitGoal,
    updateGoal,
    joinGoal,
    setDone,
    archiveGoal,
    restoreGoal,
    archivedList,
    createCheckin,
    voidCheckin,
    rewriteCheckin,
    recognizeCheckin,
    personResults: require('./person-results.cjs').createPersonResults({
      db, requireCondition, userById, allDepartments, canAccessReview, selectedMonthRange, today,
      model, visibility, isLinked, goalInMonth, descendants, rollupIdsFor, round4
    }),
    periodSnapshot,
    savePeriodReview,
    myCheckins,
    goalDetail,
    toggleCheer,
    markSeen,
    applyDirectoryManagers,
    ownedCounts,
    openGoalsForUser,
    handoverGoals,
    peopleList,
    isLinked,
    canManage
  };
}
module.exports = {
  createGoalDomain,
  DEFAULT_SETTINGS,
  MAX_DEPTH,
  monthRange,
  dayNum,
  isDate
};
