'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { importContacts, MAX_DEPT_DEPTH, normalizeOptions } = require('./directory.cjs');
const { encryptSecret, decryptSecret } = require('./accounts.cjs');

const id = () => crypto.randomBytes(16).toString('hex');

function deptDepthOf(departments, deptId) {
  const byId = new Map(departments.map(d => [d.id, d]));
  let depth = 0;
  const seen = new Set();
  for (let cur = byId.get(deptId); cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : null) {
    seen.add(cur.id);
    depth++;
  }
  return depth;
}

function deptFullPath(departments, deptId) {
  if (deptId === null || deptId === undefined) return '公司直属';
  const byId = new Map(departments.map(d => [d.id, d]));
  const names = [];
  const seen = new Set();
  for (let cur = byId.get(deptId); cur && !seen.has(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : null) {
    seen.add(cur.id);
    names.unshift(cur.name);
  }
  return names.length ? names.join(' / ') : '未分配部门';
}

function createManagement(c) {
  const {
    db, goals, requireCondition: check, can, canManageAccount,
    hashPassword, verifyPassword, passwordValue, issueToken, digest,
    audit, orgChanged, backupTo, base, mode, revision, bumpRevision
  } = c;
  const started = Date.now();
  const requireCapability = (user, value) => check(can(user, value), '你没有此项管理权限。', 403);

  async function event(user, action, subject) {
    await audit(user.id, action, subject);
    await goals.emit(user.id, 'org.changed', null, null, { action });
  }

  async function ensureInviteKey() {
    let key = db.readMeta('teamInviteCipherKey');
    if (!key || !/^[a-f0-9]{64}$/.test(key)) {
      key = crypto.randomBytes(32).toString('hex');
      await db.writeMeta('teamInviteCipherKey', key);
    }
    return key;
  }

  function joinPath(token) {
    return `${base || '/'}${base ? '/' : ''}#/join?t=${token}`;
  }

  async function recordedBackup(user,label) {
    const key=id();
    await db.query('SAVEPOINT workbench_backup');
    try {
      const file=await backupTo(label);
      await db.run("INSERT INTO backups(id,actor,filename,label,status,bytes) VALUES (?,?,?,?,'ready',?)",key,user.id,file,label,(await require('../db/backup.cjs').backupInfo(db,file)).bytes);
      await db.query('RELEASE SAVEPOINT workbench_backup');
      await event(user,'backup.create',key);
      return {id:key,status:'ready',file};
    } catch(e) {
      await db.query('ROLLBACK TO SAVEPOINT workbench_backup');
      await db.query('RELEASE SAVEPOINT workbench_backup');
      await db.run("INSERT INTO backups(id,actor,label,status,error) VALUES (?,?,?,'failed',?)",key,user.id,label,'备份失败，请检查数据库连接和备份工具。');
      await event(user,'backup.failed',key);
      return {id:key,status:'failed',error:'备份失败，请检查数据库连接和备份工具。'};
    }
  }

  async function workbook(payload, fn) {
    check(typeof payload?.content === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(payload.content), '请上传有效的 XLSX 通讯录。');
    const bytes = Buffer.from(payload.content, 'base64');
    check(bytes.length > 0 && bytes.length <= 5 * 1024 * 1024, '通讯录文件不能超过 5 MB。', 413);
    check(bytes.subarray(0, 2).toString() === 'PK', '文件不是有效的 XLSX 通讯录。');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-directory-'));
    const file = path.join(directory, 'contacts.xlsx');
    try {
      fs.writeFileSync(file, bytes, { mode: 0o600 });
      return await fn(file);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  async function handle({ pathname, method, user, request, response, send, mutate }) {
    if (pathname === '/api/account' && method === 'GET') {
      const data = await c.bootstrapFor(user);
      send(response, 200, { account: { ...c.adminUser(user), businessRole: data.access.role }, capabilities: c.capabilities(user) });
      return true;
    }
    if (pathname === '/api/account/password' && method === 'POST') {
      await mutate(async body => {
        check(await verifyPassword(body.currentPassword, user.password_hash), '原密码不正确。', 403);
        await db.run('UPDATE users SET password_hash=?,version=version+1 WHERE id=?', await hashPassword(passwordValue(body.password, check)), user.id);
        await db.run('UPDATE account_tokens SET used_at=now() WHERE user_id=? AND used_at IS NULL', user.id);
        await db.run('DELETE FROM sessions WHERE user_id=?', user.id);
        await event(user, 'account.password', user.id);
        return { reauthenticate: true };
      });
      return true;
    }
    if (pathname === '/api/account/sessions/revoke' && method === 'POST') {
      await mutate(async () => {
        await db.run('DELETE FROM sessions WHERE user_id=?', user.id);
        await event(user, 'account.logout_all', user.id);
        return { reauthenticate: true };
      });
      return true;
    }
    const tokenMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/activation$/);
    if (tokenMatch && method === 'POST') {
      requireCapability(user, 'members.manage');
      await mutate(async () => {
        const target = db.userById(Number(tokenMatch[1]));
        check(target?.active && target.phone, '请先启用账号并配置手机号。', 404);
        check(canManageAccount(user, target), '只有公司负责人可以为管理人员重置密码。', 403);
        const token = await issueToken(db, target.id, user.id);
        await db.run('DELETE FROM sessions WHERE user_id=?', target.id);
        await event(user, 'account.activation', target.id);
        return { path: `${base || '/'}${base ? '/' : ''}#/activate?token=${token}`, expiresAt: new Date(Date.now() + 1800000).toISOString() };
      });
      return true;
    }

    // ---------- 团队统一入驻链接与无手机号入驻确认 ----------
    if (pathname === '/api/admin/team-invite' && method === 'GET') {
      requireCapability(user, 'members.manage');
      const latest = await db.one('SELECT * FROM team_invites ORDER BY created_at DESC LIMIT 1');
      let activeInvite = null;
      let lastClosedReason = null;
      if (latest) {
        const expired = new Date(latest.expires_at).getTime() <= Date.now();
        const issuerAvailable = can(db.userById(latest.created_by), 'members.manage');
        if (!latest.revoked_at && !expired && issuerAvailable) {
          const key = db.readMeta('teamInviteCipherKey');
          const secret = key ? decryptSecret(latest.secret_box, key) : null;
          if (secret?.token && secret?.code) {
            activeInvite = {
              id: latest.id,
              path: joinPath(secret.token),
              code: secret.code,
              expiresAt: latest.expires_at,
              failures: Number(latest.failures || 0),
              maxFailures: Number(latest.max_failures || 20),
              createdAt: latest.created_at
            };
          }
        } else {
          lastClosedReason = latest.revoked_reason || (!issuerAvailable ? 'issuer_unavailable' : expired ? 'expired' : 'closed');
        }
      }
      const manageablePending = db.allUsers().filter(u => u.active && u.role !== 'owner' && !u.password_hash && canManageAccount(user, u));
      const pendingRows = await db.many("SELECT * FROM join_requests WHERE status='pending' ORDER BY created_at ASC");
      const phonesByUser = new Map();
      const usersByPhone = new Map();
      for (const r of pendingRows) {
        if (!phonesByUser.has(r.user_id)) phonesByUser.set(r.user_id, new Set());
        phonesByUser.get(r.user_id).add(r.phone);
        if (!usersByPhone.has(r.phone)) usersByPhone.set(r.phone, new Set());
        usersByPhone.get(r.phone).add(r.user_id);
      }
      const departments = db.allDepartments();
      const pendingRequests = pendingRows
        .map(r => {
          const target = db.userById(r.user_id);
          if (!target || !target.active || target.password_hash || target.role === 'owner' || !canManageAccount(user, target)) return null;
          const phoneTaken = db.allUsers().some(u => u.id !== target.id && u.active && u.phone === r.phone);
          const ambiguous = (phonesByUser.get(r.user_id)?.size || 0) > 1 || (usersByPhone.get(r.phone)?.size || 0) > 1 || phoneTaken;
          return {
            id: r.id,
            userId: target.id,
            name: target.name,
            title: target.title || '',
            dept: deptFullPath(departments, target.department_id),
            submittedName: r.submitted_name,
            phone: r.phone,
            createdAt: r.created_at,
            ambiguous,
            phoneTaken
          };
        })
        .filter(Boolean);

      send(response, 200, {
        activeInvite,
        lastClosedReason,
        pendingLoginCount: manageablePending.length,
        phonelessPendingCount: manageablePending.filter(u => !u.phone).length,
        pendingRequests
      });
      return true;
    }

    if (pathname === '/api/admin/team-invite' && method === 'POST') {
      requireCapability(user, 'members.manage');
      await mutate(async body => {
        const hours = [24, 48, 168].includes(Number(body?.hours)) ? Number(body.hours) : 48;
        const token = crypto.randomBytes(32).toString('hex');
        const code = String(crypto.randomInt(100000, 1000000));
        const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        const key = await ensureInviteKey();
        const secretBox = encryptSecret({ token, code }, key);
        const inviteId = id();
        await db.run("UPDATE team_invites SET revoked_at=now(), revoked_reason='rotated' WHERE revoked_at IS NULL");
        await db.run(
          'INSERT INTO team_invites(id,token_hash,code_hash,secret_box,expires_at,max_failures,failures,created_by) VALUES (?,?,?,?,?,20,0,?)',
          inviteId, digest(token), digest(code), secretBox, expiresAt, user.id
        );
        await bumpRevision();
        await event(user, 'account.team_invite', user.id);
        return {
          invite: {
            id: inviteId,
            path: joinPath(token),
            code,
            expiresAt,
            failures: 0,
            maxFailures: 20,
            hours
          }
        };
      });
      return true;
    }

    if (pathname === '/api/admin/team-invite' && method === 'DELETE') {
      requireCapability(user, 'members.manage');
      await mutate(async () => {
        await db.run("UPDATE team_invites SET revoked_at=now(), revoked_reason='manual' WHERE revoked_at IS NULL");
        await bumpRevision();
        await event(user, 'account.team_invite_revoke', user.id);
        return { revoked: true };
      });
      return true;
    }

    if (pathname === '/api/admin/join-requests/approve' && method === 'POST') {
      requireCapability(user, 'members.manage');
      await mutate(async body => {
        let approvedCount = 0;
        let skippedAmbiguous = 0;

        if (body?.approveAll === true) {
          const rows = await db.many("SELECT * FROM join_requests WHERE status='pending' ORDER BY created_at ASC FOR UPDATE");
          const validRows = rows.filter(r => {
            const target = db.userById(r.user_id);
            return target && target.active && !target.password_hash && target.role !== 'owner' && canManageAccount(user, target);
          });
          const phonesByUser = new Map();
          const usersByPhone = new Map();
          for (const r of validRows) {
            if (!phonesByUser.has(r.user_id)) phonesByUser.set(r.user_id, new Set());
            phonesByUser.get(r.user_id).add(r.phone);
            if (!usersByPhone.has(r.phone)) usersByPhone.set(r.phone, new Set());
            usersByPhone.get(r.phone).add(r.user_id);
          }
          const processedUsers = new Set();
          for (const r of validRows) {
            if (processedUsers.has(r.user_id)) continue;
            const phoneTaken = db.allUsers().some(u => u.id !== r.user_id && u.active && u.phone === r.phone);
            if ((phonesByUser.get(r.user_id)?.size || 0) > 1 || (usersByPhone.get(r.phone)?.size || 0) > 1 || phoneTaken) {
              skippedAmbiguous++;
              processedUsers.add(r.user_id);
              continue;
            }
            const latestSame = validRows.filter(x => x.user_id === r.user_id && x.phone === r.phone).at(-1) || r;
            const updated = await db.run(
              'UPDATE users SET phone=?, password_hash=?, version=version+1 WHERE id=? AND active=1 AND password_hash IS NULL',
              latestSame.phone, latestSame.password_hash, latestSame.user_id
            );
            if (updated.rowCount === 1) {
              await db.run('DELETE FROM sessions WHERE user_id=?', latestSame.user_id);
              await db.run('UPDATE account_tokens SET used_at=now() WHERE user_id=? AND used_at IS NULL', latestSame.user_id);
              await db.run("UPDATE join_requests SET status='approved', reviewed_by=?, reviewed_at=now() WHERE id=?", user.id, latestSame.id);
              await db.run("UPDATE join_requests SET status='rejected', reviewed_by=?, reviewed_at=now() WHERE status='pending' AND (user_id=? OR phone=?) AND id<>?", user.id, latestSame.user_id, latestSame.phone, latestSame.id);
              await audit(user.id, 'account.join_approve', latestSame.user_id);
              await db.loadCommon();
              approvedCount++;
            }
            processedUsers.add(r.user_id);
          }
          check(approvedCount > 0 || skippedAmbiguous > 0, '当前没有待确认的入驻申请。', 409);
        } else {
          check(typeof body?.id === 'string' && /^[a-f0-9]{32}$/.test(body.id), '申请编号无效。');
          const row = await db.one("SELECT * FROM join_requests WHERE id=? AND status='pending' FOR UPDATE", body.id);
          check(row, '该入驻申请不存在或已处理。', 404);
          const target = db.userById(row.user_id);
          check(target && target.active && !target.password_hash && target.role !== 'owner', '该成员账号已配置登录或已停用。', 409);
          check(canManageAccount(user, target), '不能管理此账号，请联系公司负责人。', 403);
          check(!db.allUsers().some(u => u.id !== target.id && u.active && u.phone === row.phone), '该手机号已被其他在职成员使用。', 409);
          await db.run('UPDATE users SET phone=?, password_hash=?, version=version+1 WHERE id=?', row.phone, row.password_hash, target.id);
          await db.run('DELETE FROM sessions WHERE user_id=?', target.id);
              await db.run('UPDATE account_tokens SET used_at=now() WHERE user_id=? AND used_at IS NULL', target.id);
          await db.run("UPDATE join_requests SET status='approved', reviewed_by=?, reviewed_at=now() WHERE id=?", user.id, row.id);
          await db.run("UPDATE join_requests SET status='rejected', reviewed_by=?, reviewed_at=now() WHERE status='pending' AND (user_id=? OR phone=?) AND id<>?", user.id, target.id, row.phone, row.id);
          await audit(user.id, 'account.join_approve', target.id);
          await db.loadCommon();
          approvedCount = 1;
        }

        const remainingPending = db.allUsers().some(u => u.active && u.role !== 'owner' && !u.password_hash);
        let autoClosedInvite = false;
        if (!remainingPending) {
          const closed = await db.run("UPDATE team_invites SET revoked_at=now(), revoked_reason='completed' WHERE revoked_at IS NULL");
          autoClosedInvite = closed.rowCount > 0;
        }
        await bumpRevision();
        await goals.emit(user.id, 'org.changed', null, null, { action: 'account.join_approve', count: approvedCount });
        return { approvedCount, skippedAmbiguous, autoClosedInvite };
      });
      return true;
    }

    const rejectMatch = pathname.match(/^\/api\/admin\/join-requests\/([a-f0-9]{32})\/reject$/);
    if (rejectMatch && method === 'POST') {
      requireCapability(user, 'members.manage');
      await mutate(async () => {
        const row = await db.one("SELECT * FROM join_requests WHERE id=? AND status='pending' FOR UPDATE", rejectMatch[1]);
        check(row, '该入驻申请不存在或已处理。', 404);
        const target = db.userById(row.user_id);
        if (target) check(canManageAccount(user, target), '不能管理此账号，请联系公司负责人。', 403);
        await db.run("UPDATE join_requests SET status='rejected', reviewed_by=?, reviewed_at=now() WHERE id=?", user.id, row.id);
        await bumpRevision();
        await event(user, 'account.join_reject', row.user_id);
        return { id: row.id };
      });
      return true;
    }

    if (pathname === '/api/admin/departments/inactive' && method === 'GET') {
      requireCapability(user, 'organization.manage');
      send(response, 200, { items: await db.many('SELECT id,name,parent_id AS "parentId",version FROM departments WHERE deleted=1 ORDER BY id') });
      return true;
    }
    const restore = pathname.match(/^\/api\/departments\/(\d+)\/restore$/);
    if (restore && method === 'POST') {
      requireCapability(user, 'organization.manage');
      await mutate(async body => {
        const row = await db.one('SELECT * FROM departments WHERE id=? AND deleted=1', Number(restore[1]));
        check(row, '部门不存在或已恢复。', 404);
        check(row.version === Number(body.version), '部门信息已变化，请重新载入。', 409);
        const parent = body.parentId === undefined ? row.parent_id : body.parentId;
        const parentId = parent === null || parent === '' ? null : Number(parent);
        if (parentId !== null) {
          const allDepts = db.allDepartments();
          check(parentId !== row.id && allDepts.some(d => d.id === parentId), '请先恢复上级部门，或选择在用的上级部门。');
          check(deptDepthOf(allDepts, parentId) < MAX_DEPT_DEPTH, `组织层级最多支持 ${MAX_DEPT_DEPTH} 级。`);
        }
        check(typeof (body.name ?? row.name) === 'string', '请填写部门名称。');
        const name = (body.name ?? row.name).trim();
        check(name && name.length <= 40, '请填写不超过 40 字的部门名称。');
        check(!db.allDepartments().some(d => d.name === name && d.parent_id === parentId), '同层级已有同名部门，请修改名称。', 409);
        await db.run('UPDATE departments SET deleted=0,name=?,parent_id=?,version=version+1 WHERE id=?', name, parentId, row.id);
        await orgChanged(user, { action: 'department.restore', subject: row.id });
        return { id: row.id };
      });
      return true;
    }
    if (pathname === '/api/admin/directory/template' && method === 'GET') {
      requireCapability(user, 'directory.import');
      const template = path.resolve(__dirname, '../../assets/directory-template.xlsx');
      response.downloadFile = { file: template, name: '成员导入模板.xlsx' };
      return true;
    }
    if (pathname === '/api/admin/directory/preview' && method === 'POST') {
      requireCapability(user, 'directory.import');
      await mutate(async body => {
        const syncOptions = normalizeOptions(body?.options);
        const summary = await workbook(body, file => importContacts(db, file, { actor: user, flexible: true, options: syncOptions }));
        const key = id(), expiresAt = new Date(Date.now() + 1800000).toISOString();
        await db.run('DELETE FROM directory_imports WHERE expires_at<now()');
        await db.run(
          'INSERT INTO directory_imports(id,actor,revision,contacts,summary,options,expires_at) VALUES (?,?,?,?,?,?,?)',
          key, user.id, revision(), JSON.stringify({ content: body.content }), JSON.stringify(summary), JSON.stringify(syncOptions), expiresAt
        );
        await event(user, 'directory.preview', key);
        return { id: key, summary, options: syncOptions, expiresAt };
      });
      return true;
    }
    const apply = pathname.match(/^\/api\/admin\/directory\/([a-f0-9]{32})\/apply$/);
    if (apply && method === 'POST') {
      requireCapability(user, 'directory.import');
      await mutate(async body => {
        const job = await db.one('SELECT * FROM directory_imports WHERE id=? AND actor=? AND applied_at IS NULL AND expires_at>now() FOR UPDATE', apply[1], user.id);
        check(job, '导入预览已失效，请重新上传预览。', 409);
        check(job.revision === revision(), '组织已发生变化，请重新预览后导入。', 409);
        const savedOptions = typeof job.options === 'string' ? JSON.parse(job.options || '{}') : (job.options || {});
        const syncOptions = normalizeOptions(savedOptions);
        check(body?.options === undefined || JSON.stringify(normalizeOptions(body.options)) === JSON.stringify(syncOptions), '同步策略已变化，请重新预览并确认后导入。', 409);
        const result = await workbook(JSON.parse(job.contacts), file => importContacts(db, file, {
          apply: true,
          actor: user,
          expectedRevision: job.revision,
          flexible: true,
          options: syncOptions,
          backup: async label => {
            const saved = await recordedBackup(user, label);
            check(saved.status === 'ready', '备份失败，导入未执行。', 503);
            return saved.file;
          }
        }));
        await db.run("UPDATE directory_imports SET applied_at=now(),contacts='{}' WHERE id=?", job.id);
        await db.loadCommon();
        const { backup, ...report } = result;
        return { report };
      });
      return true;
    }
    if (pathname === '/api/admin/audit' && method === 'GET') {
      requireCapability(user, 'audit.system');
      const params = new URL(request.url, 'http://localhost').searchParams;
      const limit = 30, before = Number(params.get('before')) || 2147483647;
      const where = ['id<?'], values = [before];
      if (!can(user, 'audit.all')) where.push("(action LIKE 'account.%' OR action LIKE 'user.%' OR action LIKE 'department.%' OR action LIKE 'directory.%')");
      if (params.get('actor')) { where.push('actor=?'); values.push(Number(params.get('actor'))); }
      if (params.get('action')) { where.push('action LIKE ?'); values.push('%' + params.get('action').slice(0, 80) + '%'); }
      for (const [key, op] of [['from', '>='], ['to', '<=']]) if (params.get(key)) {
        check(/^\d{4}-\d{2}-\d{2}$/.test(params.get(key)), '日期格式不正确。');
        where.push('created_at ' + op + ' ?::date' + (key === 'to' ? " + interval '1 day' - interval '1 microsecond'" : ''));
        values.push(params.get(key));
      }
      const rows = await db.many('SELECT id,actor,action,subject,created_at AS at FROM audit WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT 31', ...values);
      const items = rows.slice(0, limit).map(row => {
        let subjectLabel = '业务记录';
        if (/^(account|user|workbench)\./.test(row.action)) subjectLabel = db.userById(Number(row.subject))?.name || db.userById(row.actor)?.name || '账号';
        else if (row.action.startsWith('department.')) subjectLabel = db.allDepartments().find(d => d.id === Number(row.subject))?.name || '部门';
        else if (row.action.startsWith('directory.')) subjectLabel = '成员通讯录';
        else if (row.action.startsWith('backup.')) subjectLabel = '数据库备份';
        else if (row.action.startsWith('settings.')) subjectLabel = '全局规则';
        else if (row.action === 'goal.handover') subjectLabel = '目标负责人交接';
        return { ...row, subjectLabel, actorName: db.userById(row.actor)?.name || '系统' };
      });
      send(response, 200, { items, next: rows.length > limit ? items.at(-1).id : null });
      return true;
    }
    if (pathname === '/api/admin/status' && method === 'GET') {
      requireCapability(user, 'system.read');
      await db.one('SELECT 1');
      const last = await db.one('SELECT status,created_at AS at FROM backups ORDER BY created_at DESC LIMIT 1');
      send(response, 200, { mode, database: '正常', version: require('../../package.json').version, uptimeSeconds: Math.floor((Date.now() - started) / 1000), lastBackup: last || null });
      return true;
    }
    if (pathname === '/api/admin/backups' && method === 'GET') {
      requireCapability(user, 'backup.manage');
      send(response, 200, { items: await db.many('SELECT id,label,status,created_at AS at,bytes,error FROM backups ORDER BY created_at DESC LIMIT 50') });
      return true;
    }
    if (pathname === '/api/admin/backups' && method === 'POST') {
      requireCapability(user, 'backup.manage');
      await mutate(async () => { const { file, ...result } = await recordedBackup(user, 'manual'); return result; });
      return true;
    }
    const download=pathname.match(/^\/api\/admin\/backups\/([a-f0-9]{32})\/download$/);
    if(download && method==='GET') {
      requireCapability(user,'backup.manage');
      const row=await db.one("SELECT * FROM backups WHERE id=? AND status='ready'",download[1]);
      check(row?.filename?.startsWith('pgbackup:'),'请重新创建数据库归档。',404);
      await require('../db/backup.cjs').backupInfo(db,row.filename);
      await event(user,'backup.download',row.id);
      response.downloadBackup=row.filename;return true;
    }
    return false;
  }
  return { handle };
}
module.exports = { createManagement };
