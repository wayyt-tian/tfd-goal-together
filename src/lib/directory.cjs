'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { backupDatabase } = require('../db/backup.cjs');

const MAX_DEPT_DEPTH = 5;
const LEGACY_PLACEHOLDERS = new Set(['公司负责人', '品牌负责人', 'AIGC负责人', 'AI成片负责人', 'TOKEN负责人', '内容负责人', 'BPO负责人']);

const assert = (condition, message) => {
  if (!condition) {
    const e = new Error(message);
    e.status = 400;
    throw e;
  }
};

function maskPhone(phone) {
  return phone && phone.length >= 11 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '未填手机号';
}

function normalizeOptions(raw = {}) {
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), '同步策略需要是 JSON 对象。');
  for (const key of ['overwriteManagers', 'syncTitles', 'syncDepartmentManagers', 'deactivateMissing']) {
    assert(raw[key] === undefined || typeof raw[key] === 'boolean', '同步策略选项需要使用布尔值。');
  }
  return {
    overwriteManagers: Boolean(raw.overwriteManagers),
    syncTitles: Boolean(raw.syncTitles),
    syncDepartmentManagers: Boolean(raw.syncDepartmentManagers),
    deactivateMissing: Boolean(raw.deactivateMissing)
  };
}

async function readContacts(sourcePath, { flexible = false } = {}) {
  let result;
  const args = [path.resolve(__dirname, '../../scripts/read-contacts.py')];
  if (flexible) args.push('--flexible');
  args.push(path.resolve(sourcePath));
  try {
    result = await execFile('python3', args, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  } catch (e) {
    throw Object.assign(new Error((e.stderr || '通讯录读取失败，请检查文件格式。').trim()), { status: 400 });
  }
  return JSON.parse(result.stdout);
}

function buildDeptPathResolver(departments) {
  const byId = new Map(departments.map(d => [d.id, d]));
  const pathOf = department => {
    if (!department) return '公司直属';
    const chain = [];
    const seen = new Set();
    for (let cur = department; cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : null) {
      seen.add(cur.id);
      chain.unshift(cur.name);
    }
    return chain.join('/');
  };
  return { byId, pathOf };
}

async function importContacts(database, sourcePath, {
  apply = false,
  actor = null,
  backup = label => backupDatabase(database, label),
  expectedRevision,
  flexible = false,
  options: rawOptions = {}
} = {}) {
  const syncOptions = normalizeOptions(rawOptions);
  const contacts = await readContacts(sourcePath, { flexible });
  assert(contacts.length > 0 && contacts.length <= 500, '一次导入仅支持 1 至 500 位成员。');
  const nonEmptyPhones = contacts.map(item => item.phone).filter(Boolean);
  assert(new Set(nonEmptyPhones).size === nonEmptyPhones.length, '通讯录存在重复手机号。');
  assert(contacts.every(item => item.sourceId && item.name && item.name.length <= 30), '成员来源 ID 或姓名无效。');
  assert(new Set(contacts.map(item => item.sourceId)).size === contacts.length, '通讯录存在重复用户 ID。');
  assert(new Set(contacts.map(item => item.company)).size === 1, '通讯录包含多个公司，需分别处理。');
  const maxAllowedDepth = flexible ? MAX_DEPT_DEPTH : 2;
  assert(
    contacts.every(item => item.departments.length <= maxAllowedDepth && item.departments.every(name => name.length <= 40)),
    flexible ? `部门名称或层级无效（最多支持${MAX_DEPT_DEPTH}级部门）。` : '部门名称或层级无效（最多两级）。'
  );

  let result;
  const report = text => { result = JSON.parse(text); };

  const execute = async () => {
    if (expectedRevision !== undefined) {
      assert(Number(database.readMeta('revision')) === expectedRevision, '组织已发生变化，请重新预览后导入。');
    }
    const metadata = key => database.readMeta(key);
    assert(metadata('configured') === '1', '请先在工作台配置公司负责人。');
    const previousRevision = Number(metadata('revision') || 0);

    const fingerprint = async () => JSON.stringify({
      legacy: metadata('performance'),
      goals: await database.one('SELECT COUNT(*) AS n, COALESCE(SUM(version),0) AS v FROM goals'),
      checkins: await database.one('SELECT COUNT(*) AS n, COALESCE(SUM(value),0) AS v FROM checkins')
    });
    const before = await fingerprint();
    const beforeUsers = await database.many('SELECT * FROM users ORDER BY id');
    const beforeDepartments = await database.many('SELECT * FROM departments WHERE deleted=0 ORDER BY id');
    const owners = beforeUsers.filter(user => user.role === 'owner' && user.active);
    assert(owners.length, '至少需要保留一位公司负责人。');
    const profiles = await database.many('SELECT * FROM directory_profiles');
    const openGoalRows = await database.many('SELECT owner_id, COUNT(*) AS n FROM goals WHERE archived_at IS NULL GROUP BY owner_id');
    const openGoalsByUser = new Map(openGoalRows.map(r => [r.owner_id, Number(r.n)]));
    const { pathOf: existingPath } = buildDeptPathResolver(beforeDepartments);

    // 1. 匹配账号（区分表内在职行与离职/停用行）
    const seenUsers = new Set();
    const activeEntries = [];
    const inactiveEntries = [];
    let skippedInactiveCount = 0;

    for (const contact of contacts) {
      const profile = profiles.find(item => item.source_id === contact.sourceId && item.source_company === contact.company);
      let user = profile && beforeUsers.find(item => item.id === profile.user_id);
      if (!user && contact.phone) {
        const phoneMatches = beforeUsers.filter(item => item.phone === contact.phone);
        assert(phoneMatches.length <= 1, `第 ${contact.sourceRow} 行匹配到多个已有账号，需要人工核对。`);
        user = phoneMatches[0];
      }
      if (!user) {
        const nameMatches = beforeUsers.filter(item => item.name === contact.name && !item.phone && !seenUsers.has(item.id));
        assert(nameMatches.length <= 1, `第 ${contact.sourceRow} 行存在多个同名且未配置手机号的账号，需要人工核对。`);
        user = nameMatches[0];
      }
      assert(!user || !seenUsers.has(user.id), `第 ${contact.sourceRow} 行与表内其他成员匹配到了同一个工作台账号（${user?.name || ''}），请先核对。`);
      if (user) seenUsers.add(user.id);

      if (contact.active === false) {
        if (!user || !user.active) {
          skippedInactiveCount++;
          continue;
        }
        assert(user.role !== 'owner', '不能通过通讯录停用公司负责人账号。');
        assert(!actor || actor.role === 'owner' || user.role === 'member', '系统管理员不能通过导入停用管理人员，请由公司负责人执行。');
        assert(!actor || user.id !== actor.id, '不能通过通讯录停用当前登录账号。');
        inactiveEntries.push({ contact, user });
        continue;
      }

      if (user) {
        const effectivePhone = contact.phone || user.phone || null;
        if (effectivePhone) {
          assert(!beforeUsers.some(other => other.id !== user.id && other.active && other.phone === effectivePhone), `第 ${contact.sourceRow} 行的手机号与其他在职账号冲突。`);
        }
        if (user.role === 'owner') {
          const phoneAligned = !contact.phone || user.phone === contact.phone;
          assert(user.name === contact.name && phoneAligned, '通讯录中公司负责人的姓名或手机号与当前账号不同，请先在工作台核对。');
        }
        if (actor && actor.role !== 'owner' && user.role !== 'member') {
          // 系统管理员导入全量花名册时：若管理账号本身无关键身份改动则原样保留跳过，若试图改动则拒绝
          const unchangedManagerAccount = user.name === contact.name && (!contact.phone || user.phone === contact.phone) && Boolean(user.active);
          assert(flexible && unchangedManagerAccount, '系统管理员不能通过导入修改管理人员，请由公司负责人执行。');
        }
      } else if (contact.phone) {
        assert(!beforeUsers.some(other => other.active && other.phone === contact.phone), `第 ${contact.sourceRow} 行的手机号已被其他在职成员使用。`);
      }
      activeEntries.push({ contact, user });
    }

    // 2. 需要归档的旧版岗位占位账号 & 不在表内的在职成员
    const archive = beforeUsers.filter(user =>
      user.active && user.role !== 'owner' && !user.phone && !user.credential && !user.password_hash &&
      !seenUsers.has(user.id) && LEGACY_PLACEHOLDERS.has(user.name)
    );
    const archiveIds = new Set(archive.map(u => u.id));
    const archivedOwnedGoals = archive.reduce((sum, u) => sum + (openGoalsByUser.get(u.id) || 0), 0);

    const missingUsers = flexible ? beforeUsers.filter(user =>
      user.active && user.role !== 'owner' && !seenUsers.has(user.id) && !archiveIds.has(user.id)
    ) : [];
    const missingToDeactivate = syncOptions.deactivateMissing
      ? missingUsers.filter(u => (!actor || u.id !== actor.id) && (!actor || actor.role === 'owner' || u.role === 'member'))
      : [];

    // 3. 部门路径与结构迁移识别
    const requiredPaths = new Set();
    for (const { contact } of activeEntries) {
      contact.departments.forEach((_, index) => requiredPaths.add(contact.departments.slice(0, index + 1).join('/')));
    }
    const existingByPath = new Map(beforeDepartments.map(d => [existingPath(d), d]));
    const reparentPlan = new Map(); // newPath -> { dept, fromPath, toPath, parentPath }
    if (flexible) {
      for (const departmentPath of [...requiredPaths].sort((a, b) => a.split('/').length - b.split('/').length)) {
        if (existingByPath.has(departmentPath)) continue;
        const parts = departmentPath.split('/');
        const leafName = parts.at(-1);
        const sameNameCandidates = beforeDepartments.filter(d =>
          d.name === leafName &&
          !requiredPaths.has(existingPath(d)) &&
          ![...reparentPlan.values()].some(p => p.dept.id === d.id) &&
          !beforeDepartments.some(child => child.parent_id === d.id && !requiredPaths.has(`${departmentPath}/${child.name}`))
        );
        if (sameNameCandidates.length === 1) {
          const movedDept = sameNameCandidates[0];
          const movedHasMatchedMember = activeEntries.some(e => e.user?.department_id === movedDept.id && e.contact.departments.join('/') === departmentPath);
          if (movedHasMatchedMember) {
            const currentPath = [...existingByPath.entries()].find(([, d]) => d.id === movedDept.id)?.[0] || existingPath(movedDept);
            const branch = [...existingByPath.entries()].filter(([p]) => p === currentPath || p.startsWith(currentPath + '/'));
            const height = Math.max(...branch.map(([p]) => p.split('/').length - currentPath.split('/').length + 1));
            assert(parts.length + height - 1 <= MAX_DEPT_DEPTH, `移动部门“${movedDept.name}”后，现有下级将超过 ${MAX_DEPT_DEPTH} 级上限，请先调整下级或补全架构后重新预览。`);
            for (const [oldPath] of branch) existingByPath.delete(oldPath);
            for (const [oldPath, d] of branch) {
              const nextPath = departmentPath + oldPath.slice(currentPath.length);
              assert(!existingByPath.has(nextPath) || existingByPath.get(nextPath).id === d.id, '移动部门后存在同名下级，请先核对架构。');
              existingByPath.set(nextPath, d);
            }
            reparentPlan.set(departmentPath, {
              dept: movedDept,
              fromPath: currentPath,
              toPath: departmentPath,
              parentPath: parts.length > 1 ? parts.slice(0, -1).join('/') : null
            });
          }
        }
      }
    }

    // 4. 直属上级解析预览
    const activeBySourceId = new Map(activeEntries.map(e => [e.contact.sourceId, e]));
    const activeByPhone = new Map();
    for (const e of activeEntries) {
      const p = e.contact.phone || e.user?.phone;
      if (p) activeByPhone.set(p, e);
    }
    const activeByName = new Map();
    for (const e of activeEntries) {
      for (const n of [e.contact.name, ...(e.contact.alternateNames || [])]) {
        if (!activeByName.has(n)) activeByName.set(n, []);
        activeByName.get(n).push(e);
      }
    }
    const deactivatedIds = new Set([...archive.map(u => u.id), ...inactiveEntries.map(e => e.user.id), ...missingToDeactivate.map(u => u.id)]);
    const remainingDbUsers = beforeUsers.filter(u => u.active && !deactivatedIds.has(u.id));

    const resolveManagerRef = contact => {
      if (!contact.managerPhone && !contact.managerSourceId && !contact.managerName) return { status: 'none' };
      if (contact.managerSourceId && activeBySourceId.has(contact.managerSourceId)) {
        return { status: 'sheet', entry: activeBySourceId.get(contact.managerSourceId) };
      }
      if (flexible && contact.managerSourceId) {
        const profile = profiles.find(p => p.source_company === contact.company && p.source_id === contact.managerSourceId);
        const match = profile && remainingDbUsers.find(u => u.id === profile.user_id);
        if (match) return { status: 'db', user: match };
      }
      if (contact.managerPhone) {
        if (activeByPhone.has(contact.managerPhone)) return { status: 'sheet', entry: activeByPhone.get(contact.managerPhone) };
        if (flexible) {
          const dbMatch = remainingDbUsers.find(u => u.phone === contact.managerPhone);
          if (dbMatch) return { status: 'db', user: dbMatch };
        }
        return { status: 'unresolved', raw: maskPhone(contact.managerPhone) };
      }
      if (flexible && contact.managerName) {
        const sheetList = activeByName.get(contact.managerName) || [];
        if (sheetList.length === 1) return { status: 'sheet', entry: sheetList[0] };
        if (sheetList.length > 1) return { status: 'ambiguous', raw: contact.managerName };
        const dbList = remainingDbUsers.filter(u => u.name === contact.managerName);
        if (dbList.length === 1) return { status: 'db', user: dbList[0] };
      }
      return { status: 'unresolved', raw: contact.managerName || '未知上级' };
    };

    let unresolvedSupervisors = 0;
    const unresolvedDetails = [];
    const managerResolutions = new Map();
    for (const entry of activeEntries) {
      const res = resolveManagerRef(entry.contact);
      managerResolutions.set(entry.contact.sourceId, res);
      if (res.status === 'unresolved' || res.status === 'ambiguous') {
        unresolvedSupervisors++;
        unresolvedDetails.push(`${entry.contact.name}（上级：${res.raw}）`);
      }
    }
    if (!flexible) {
      assert(!unresolvedSupervisors, `${unresolvedSupervisors} 位成员的直属上级不在这份通讯录里，请先核对。`);
    }

    // 计算结构化差异（供预览界面展示，不含明文手机号）
    const addedUsers = [];
    const updatedUsers = [];
    let plannedReportingChanges = 0;

    for (const entry of activeEntries) {
      const { contact, user } = entry;
      const targetDeptPath = contact.departments.length ? contact.departments.join('/') : '公司直属';
      const mgrRes = managerResolutions.get(contact.sourceId);
      const targetManagerName = mgrRes?.status === 'sheet' ? mgrRes.entry.contact.name : mgrRes?.status === 'db' ? mgrRes.user.name : '';

      if (!user) {
        if (targetManagerName && targetManagerName !== contact.name) plannedReportingChanges++;
        addedUsers.push({
          name: contact.name,
          deptPath: targetDeptPath,
          title: contact.title || '',
          hasPhone: Boolean(contact.phone),
          phoneMasked: maskPhone(contact.phone),
          managerName: targetManagerName
        });
      } else {
        const lockedManagerAccount = actor && actor.role !== 'owner' && user.role !== 'member';
        if (lockedManagerAccount) continue;
        const diffs = [];
        const prevDeptPath = user.department_id ? existingPath(beforeDepartments.find(d => d.id === user.department_id)) : '公司直属';
        if (user.role !== 'owner' || contact.departments.length > 0 || user.department_id !== null) {
          if (prevDeptPath !== targetDeptPath) diffs.push({ field: 'dept', label: '部门', from: prevDeptPath, to: targetDeptPath });
        }
        if (!user.active) diffs.push({ field: 'reactivated', label: '状态', from: '已停用', to: '恢复在职' });
        if (user.name !== contact.name) diffs.push({ field: 'name', label: '姓名', from: user.name, to: contact.name });
        const nextPhone = contact.phone || user.phone || null;
        if ((user.phone || null) !== nextPhone) diffs.push({ field: 'phone', label: '手机号', from: maskPhone(user.phone), to: maskPhone(nextPhone) });

        const prevTitle = user.title || '';
        const shouldUpdateTitle = contact.title && ((!prevTitle) || (flexible && syncOptions.syncTitles && user.role !== 'owner' && prevTitle !== contact.title));
        if (shouldUpdateTitle && prevTitle !== contact.title) {
          diffs.push({ field: 'title', label: '职务', from: prevTitle || '未填', to: contact.title });
        }

        const prevManagerName = user.manager_id ? (beforeUsers.find(u => u.id === user.manager_id)?.name || '') : '';
        if (targetManagerName && targetManagerName !== contact.name && user.role !== 'owner') {
          if (!user.manager_id || (flexible && syncOptions.overwriteManagers && prevManagerName !== targetManagerName)) {
            if (prevManagerName !== targetManagerName) {
              diffs.push({ field: 'manager', label: '直属上级', from: prevManagerName || '未设置', to: targetManagerName });
              plannedReportingChanges++;
            }
          }
        }
        if (diffs.length) {
          updatedUsers.push({
            id: user.id,
            name: contact.name,
            diffs,
            openGoals: openGoalsByUser.get(user.id) || 0
          });
        }
      }
    }

    const newDeptPaths = [...requiredPaths].filter(p => !existingByPath.has(p) && !reparentPlan.has(p));
    const departedList = [
      ...inactiveEntries.map(({ user, contact }) => ({
        id: user.id,
        name: user.name,
        dept: user.department_id ? existingPath(beforeDepartments.find(d => d.id === user.department_id)) : '公司直属',
        reason: `表内标记“${contact.statusLabel || '已离职'}”`,
        openGoals: openGoalsByUser.get(user.id) || 0,
        willDeactivate: true
      })),
      ...missingUsers.map(u => ({
        id: u.id,
        name: u.name,
        dept: u.department_id ? existingPath(beforeDepartments.find(d => d.id === u.department_id)) : '公司直属',
        reason: '不在本次表格内',
        openGoals: openGoalsByUser.get(u.id) || 0,
        willDeactivate: missingToDeactivate.some(x => x.id === u.id)
      }))
    ];
    const deactivatedGoalsCount = archivedOwnedGoals +
      departedList.filter(d => d.willDeactivate).reduce((sum, d) => sum + d.openGoals, 0);
    const phonelessPendingCount = activeEntries.filter(({ contact, user }) =>
      !(contact.phone || user?.phone) && !user?.password_hash && user?.role !== 'owner'
    ).length;
    const multiDeptUsers = activeEntries.filter(e => e.contact.extraDepartments?.length).map(e => e.contact.name);

    const summary = {
      source: path.basename(sourcePath),
      company: contacts[0].company,
      contacts: activeEntries.length,
      newUsers: activeEntries.filter(item => !item.user).length,
      matchedUsers: activeEntries.filter(item => item.user).length,
      archivedPlaceholders: archive.map(user => user.name),
      goalsOwnedByArchived: deactivatedGoalsCount,
      importedFirstLevel: [...requiredPaths].filter(item => !item.includes('/')).length,
      importedSecondLevel: [...requiredPaths].filter(item => item.includes('/')).length,
      newDepartments: newDeptPaths.length,
      pendingLogin: activeEntries.filter(item => !item.user?.password_hash).length,
      withSupervisor: activeEntries.filter(item => item.contact.managerPhone || item.contact.managerSourceId || item.contact.managerName).length,
      unresolvedSupervisors,
      ...(flexible ? {
        updatedCount: updatedUsers.length,
        deactivatedCount: inactiveEntries.length + missingToDeactivate.length,
        phonelessPendingCount,
        options: syncOptions,
        changes: {
          addedUsers,
          updatedUsers,
          departedUsers: departedList,
          newDepartmentPaths: newDeptPaths,
          reparentedDepartments: [...reparentPlan.values()].map(p => ({ id: p.dept.id, name: p.dept.name, from: p.fromPath, to: p.toPath })),
          multiDeptUsers,
          unresolvedDetails,
          skippedInactiveCount
        }
      } : {})
    };

    if (!apply) {
      report(JSON.stringify({
        mode: '计划（未写入）',
        ...summary,
        retainedEmptyDepartments: [...existingByPath.keys()].filter(departmentPath => !requiredPaths.has(departmentPath)),
        hint: [
          '确认无误后追加 --apply 执行导入，执行前会自动备份数据库。',
          deactivatedGoalsCount ? `有 ${deactivatedGoalsCount} 个目标由即将归档或停用的账号负责，导入后请在成员页或目标页转交给在职负责人。` : ''
        ].filter(Boolean)
      }, null, 2));
      return;
    }

    // ---------- 写入 ----------
    const backupPath = await backup('before-contact-import');
    const departmentIds = new Map(beforeDepartments.map(department => [existingPath(department), department.id]));

    for (const departmentPath of [...requiredPaths].sort((first, second) => first.split('/').length - second.split('/').length)) {
      if (departmentIds.has(departmentPath)) continue;
      const parts = departmentPath.split('/');
      const parentId = parts.length > 1 ? departmentIds.get(parts.slice(0, -1).join('/')) ?? null : null;
      if (reparentPlan.has(departmentPath)) {
        const moved = reparentPlan.get(departmentPath).dept;
        await database.run('UPDATE departments SET parent_id=?, version=version+1 WHERE id=?', parentId, moved.id);
        const fromPath = reparentPlan.get(departmentPath).fromPath;
        const branch = [...departmentIds].filter(([p]) => p === fromPath || p.startsWith(fromPath + '/'));
        for (const [oldPath] of branch) departmentIds.delete(oldPath);
        for (const [oldPath, id] of branch) departmentIds.set(departmentPath + oldPath.slice(fromPath.length), id);
        departmentIds.set(departmentPath, moved.id);
        continue;
      }
      const id = Number((await database.run('INSERT INTO departments(name,parent_id) VALUES (?,?)', parts.at(-1), parentId)).id);
      departmentIds.set(departmentPath, id);
    }

    const userIdsBySource = new Map();
    const userIdsByPhone = new Map();

    for (const { contact, user } of activeEntries) {
      const departmentId = contact.departments.length ? departmentIds.get(contact.departments.join('/')) : null;
      let id = user?.id;
      if (user) {
        const lockedManagerAccount = actor && actor.role !== 'owner' && user.role !== 'member';
        if (!lockedManagerAccount) {
          const nextPhone = contact.phone || user.phone || null;
          const nextDeptId = user.role === 'owner' && !contact.departments.length ? user.department_id : departmentId;
          await database.run(
            'UPDATE users SET name=?,phone=?,department_id=?,active=1,version=version+1 WHERE id=?',
            contact.name, nextPhone, nextDeptId, id
          );
          if (user.name !== contact.name || user.phone !== nextPhone || user.department_id !== nextDeptId) {
            await database.run('DELETE FROM sessions WHERE user_id=?', id);
          }
          if (contact.title) {
            if (flexible && syncOptions.syncTitles && user.role !== 'owner') {
              await database.run('UPDATE users SET title=? WHERE id=?', contact.title.slice(0, 40), id);
            } else {
              await database.run("UPDATE users SET title=? WHERE id=? AND (title IS NULL OR title='')", contact.title.slice(0, 40), id);
            }
          }
        }
      } else {
        id = Number((await database.run('INSERT INTO users(name,phone,department_id,title) VALUES (?,?,?,?)', contact.name, contact.phone, departmentId, (contact.title || '').slice(0, 40))).id);
      }
      userIdsBySource.set(contact.sourceId, id);
      const effectivePhone = contact.phone || user?.phone;
      if (effectivePhone) userIdsByPhone.set(effectivePhone, id);
    }

    const resolvedManagerIdFor = contact => {
      const res = managerResolutions.get(contact.sourceId);
      if (!res) return null;
      if (res.status === 'sheet') return userIdsBySource.get(res.entry.contact.sourceId) || null;
      if (res.status === 'db') return res.user.id;
      return null;
    };

    for (const { contact } of activeEntries) {
      const uid = userIdsBySource.get(contact.sourceId);
      const directManagerId = resolvedManagerIdFor(contact);
      await database.run(
        'INSERT INTO directory_profiles(user_id,source_id,source_company,alternate_names,direct_manager_id,source_row) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET source_id=excluded.source_id,source_company=excluded.source_company,alternate_names=excluded.alternate_names,direct_manager_id=excluded.direct_manager_id,source_row=excluded.source_row',
        uid, contact.sourceId, contact.company, JSON.stringify(contact.alternateNames || []), directManagerId, contact.sourceRow
      );
    }

    // 汇报线：默认只补空的；勾选 overwriteManagers 时按表内同步更新（防循环、不改公司负责人）
    let reportingLines = 0;
    const currentUsersMap = new Map((await database.many('SELECT id, role, manager_id FROM users')).map(row => [row.id, row]));
    const managerOf = new Map([...currentUsersMap.values()].map(row => [row.id, row.manager_id]));
    const createsCycle = (userId, managerId) => {
      const seen = new Set();
      for (let cursor = managerId; cursor && !seen.has(cursor); cursor = managerOf.get(cursor)) {
        if (cursor === userId) return true;
        seen.add(cursor);
      }
      return false;
    };

    for (const { contact, user } of activeEntries) {
      const userId = userIdsBySource.get(contact.sourceId);
      const targetUser = currentUsersMap.get(userId);
      if (!targetUser || targetUser.role === 'owner') continue;
      if (actor && actor.role === 'system_admin') {
        if (targetUser.role !== 'member') continue;
      }
      const managerId = resolvedManagerIdFor(contact);
      if (!managerId || managerId === userId || createsCycle(userId, managerId)) continue;
      if (actor && actor.role === 'system_admin' && managerId === actor.id) continue;
      const prevManager = managerOf.get(userId) || null;
      if (prevManager === managerId) continue;
      if (prevManager && !(flexible && syncOptions.overwriteManagers)) continue;
      await database.run('UPDATE users SET manager_id=?,version=version+1 WHERE id=?', managerId, userId);
      if (user && prevManager !== managerId) await database.run('DELETE FROM sessions WHERE user_id=?', userId);
      managerOf.set(userId, managerId);
      reportingLines++;
    }

    // 部门负责人同步（可选）
    let syncedDeptManagers = 0;
    if (flexible && syncOptions.syncDepartmentManagers) {
      const leadersByDept = new Map();
      for (const { contact } of activeEntries) {
        if (!contact.isDeptLeader || !contact.departments.length) continue;
        const deptId = departmentIds.get(contact.departments.join('/'));
        const uid = userIdsBySource.get(contact.sourceId);
        if (!deptId || !uid) continue;
        if (actor && actor.role === 'system_admin' && uid === actor.id) continue;
        if (!leadersByDept.has(deptId)) leadersByDept.set(deptId, uid);
      }
      for (const [deptId, uid] of leadersByDept) {
        const res = await database.run('UPDATE departments SET manager_id=?,version=version+1 WHERE id=? AND COALESCE(manager_id,0)<>?', uid, deptId, uid);
        syncedDeptManagers += Number(res.rowCount || 0);
      }
    }

    // 归档旧版岗位占位账号（与历史契约一致：清空指向占位账号的汇报线）
    for (const user of archive) {
      await database.run('UPDATE users SET active=0,version=version+1 WHERE id=?', user.id);
      await database.run('UPDATE departments SET manager_id=NULL,version=version+1 WHERE manager_id=?', user.id);
      await database.run('UPDATE users SET manager_id=NULL,version=version+1 WHERE manager_id=?', user.id);
      await database.run('DELETE FROM sessions WHERE user_id=?', user.id);
    }

    // 停用表内标记离职/停用或勾选停用的缺席成员（下属自动上移至原上级，保留历史目标待交接）
    const toDeactivate = [...inactiveEntries.map(e => e.user), ...missingToDeactivate];
    const deactivatedUsers = [];
    for (const target of toDeactivate) {
      const fresh = await database.one('SELECT id, name, manager_id FROM users WHERE id=?', target.id);
      await database.run('UPDATE users SET manager_id=?,version=version+1 WHERE manager_id=?', fresh?.manager_id ?? null, target.id);
      await database.run('UPDATE users SET active=0,version=version+1 WHERE id=?', target.id);
      await database.run('UPDATE departments SET manager_id=NULL,version=version+1 WHERE manager_id=?', target.id);
      await database.run('DELETE FROM sessions WHERE user_id=?', target.id);
      deactivatedUsers.push({
        id: target.id,
        name: target.name,
        openGoals: openGoalsByUser.get(target.id) || 0
      });
    }

    if ((await fingerprint()) !== before) throw new Error('目标或进展被意外改动，导入已撤回。');
    const importedAt = new Date().toISOString();
    const auditAction = flexible ? 'directory.sync' : 'directory.initialize';
    const compactAuditSubject = {
      source: summary.source,
      contacts: summary.contacts,
      newUsers: summary.newUsers,
      matchedUsers: summary.matchedUsers,
      newDepartments: summary.newDepartments,
      reportingLines,
      deactivatedCount: deactivatedUsers.length
    };
    const initialization = {
      source: summary.source,
      company: summary.company,
      contacts: summary.contacts,
      newUsers: summary.newUsers,
      matchedUsers: summary.matchedUsers,
      newDepartments: summary.newDepartments,
      pendingLogin: summary.pendingLogin,
      reportingLines,
      syncedDeptManagers,
      importedAt,
      sourceHash: crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')
    };
    await database.run('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', 'directoryInitialization', JSON.stringify(initialization));
    await database.run('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', 'revision', String(previousRevision + 1));
    await database.run('INSERT INTO audit(actor,action,subject,created_at) VALUES (?,?,?,?)', (actor?.id || owners[0].id), auditAction, JSON.stringify(compactAuditSubject), importedAt);
    await database.run(
      "INSERT INTO events(created_at,actor_id,type,goal_id,ref_id,payload) VALUES (?,?,'org.changed',NULL,NULL,?)",
      importedAt,
      (actor?.id || owners[0].id),
      JSON.stringify({
        action: auditAction,
        contacts: summary.contacts,
        reportingLines,
        deactivatedCount: deactivatedUsers.length
      })
    );
    const event = await database.one('SELECT value FROM event_clock WHERE id=1');
    database.context().seq = event.value;
    database.context().eventTypes.add('org.changed');
    await database.notify();

    report(JSON.stringify({
      mode: '已写入',
      ...summary,
      reportingLines,
      ...(flexible ? { syncedDeptManagers, deactivatedUsers } : {}),
      revision: previousRevision + 1,
      backup: backupPath
    }, null, 2));
  };

  if (database.context()) await execute();
  else await database.scope(execute, { write: apply, lock: apply ? 'organization' : null });
  return result;
}

module.exports = { readContacts, importContacts, MAX_DEPT_DEPTH, normalizeOptions };
