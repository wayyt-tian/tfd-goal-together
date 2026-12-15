import { useState } from 'react';
import {setPageQuery} from "../page-state.js";
import { Ui, joinNodes, renderInto } from "../react-runtime.jsx";
// 设置（公司负责人 / 系统管理员）：成员与汇报关系、调岗/离职在途目标批量移交向导、最多五级组织架构、规则、已归档、数据。
import { activationDialog, RolesHelp, TeamInvitePanel, DirectoryTools, DepartmentRecovery, DataTools } from "./admin-tools.jsx";
import { get, request } from "../api.js";
import { store, person, mutate, reload, hasCapability } from "../store.js";
import { esc, icon, avatar, sheet, toast, busy, fieldError, confirmSheet, shortDate, relTime, statusChip, plainUnit, $ } from "../ui.jsx";
import { pickPeople } from "../forms.jsx";

const MAX_DEPT_DEPTH = 5;
const workbenchRoles = {manager: '团队主管', sales: '销售顾问', marketing: '营销伙伴', ops: '履约运营'};
const canSetWorkbench = () => !store.demo && hasCapability('roles.assign');

function WorkbenchAccess({ user }) {
  const [role, setRole] = useState(user?.workbenchRole || '');
  return <>
    <Ui as="div" className="inline-fields">
      <label className="field slim">
        <span>创浪屿访问权限与岗位</span>
        <select name="workbenchRole" value={role} onChange={e => setRole(e.target.value)}>
          <option value="">不开放访问</option>
          {Object.entries(workbenchRoles).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="field slim">
        <span>创浪屿接单状态</span>
        <select name="workbenchAvailable" defaultValue={user?.workbenchAvailable === false ? 'paused' : 'available'} disabled={!role}>
          <option value="available">在岗接单</option>
          <option value="paused">暂停接单</option>
        </select>
      </label>
    </Ui>
    <p className="muted small">{role ? '暂停接单后仍可登录创浪屿。选择“不开放访问”可撤销权限。' : '仅分配岗位的在职成员可进入创浪屿。共创台管理角色不授予访问权限。'}</p>
  </>;
}

const TABS = [['members', 'users', '成员'], ['org', 'building-2', '组织'], ['rules', 'list-checks', '规则'], ['archived', 'archive', '已归档'], ['data', 'layers', '数据']];
const visibleTabs = () => TABS.filter(([key]) => !['rules', 'archived'].includes(key) || hasCapability(key === 'rules' ? 'rules.manage' : 'goals.handover'));
const memberRole = u => u.role === 'owner' ? '公司负责人' : u.role === 'system_admin' ? '系统管理员' : store.departments.some(d => d.managerId === u.id) || [...store.people.values()].some(p => p.managerId === u.id && p.active) ? '业务负责人' : '成员';

const s = {
  users: null,
  archived: null,
  q: '',
  dept: '',
  workbench: '',
  limit: 40,
  inviteTick: 0,
  ctx: null
};

async function loadUsers(ctx = s.ctx) {
  try {
    s.users = (await get('/api/admin/users')).users;
  } catch (e) {
    toast(esc(e.message), 'error');
  }
  ctx?.refresh();
}
async function loadArchived(ctx = s.ctx) {
  try {
    s.archived = (await get('/api/archived')).items;
  } catch (e) {
    toast(esc(e.message), 'error');
  }
  ctx?.refresh();
}

function deptSubtreeIds(rootId) {
  const out = new Set();
  const walk = id => {
    out.add(id);
    for (const child of store.departments.filter(d => d.parentId === id)) {
      if (!out.has(child.id)) walk(child.id);
    }
  };
  if (rootId) walk(rootId);
  return out;
}

function deptSubtreeHeight(rootId) {
  const kids = store.departments.filter(d => d.parentId === rootId);
  return 1 + Math.max(0, ...kids.map(k => deptSubtreeHeight(k.id)));
}

function flatDepartments({ excludeSubtreeOf = null, maxDepth = MAX_DEPT_DEPTH } = {}) {
  const excluded = excludeSubtreeOf ? deptSubtreeIds(excludeSubtreeOf) : new Set();
  const list = [];
  const walk = (parentId, depth, pathPrefix) => {
    if (depth > maxDepth) return;
    for (const d of store.departments.filter(item => (item.parentId ?? null) === parentId)) {
      if (excluded.has(d.id)) continue;
      const path = pathPrefix ? `${pathPrefix} / ${d.name}` : d.name;
      list.push({ ...d, depth, path });
      walk(d.id, depth + 1, path);
    }
  };
  walk(null, 1, '');
  return list;
}

// 在途目标批量移交向导：默认仅移交未完成的在途目标，冻结历史已达成与已归档目标归属，也可按需全量移交
async function openHandoverWizard(user, ctx, { parentClose = null, reason = '' } = {}) {
  let info;
  try {
    info = await get(`/api/admin/users/${user.id}/open-goals`);
  } catch (error) {
    toast(esc(error.message), 'error');
    return false;
  }
  const openGoals = info.openGoals || [];
  const historyCount = (info.doneCount || 0) + (info.archivedCount || 0);
  if (!openGoals.length && !historyCount) {
    toast(`${esc(user.name)} 名下没有需要交接的目标`);
    return false;
  }

  return new Promise(resolve => {
    let doneOk = false;
    const selected = new Set(openGoals.map(g => g.id));
    let includeHistory = openGoals.length === 0 && historyCount > 0;
    let toId = user.managerId && person(user.managerId)?.active && user.managerId !== user.id ? user.managerId : null;

    const toHtml = () => toId
      ? <Ui as="span" className={"pill"}>{avatar(toId, 'xs')}{esc(person(toId).name)}<Ui as="small" className={"muted"}>{" · "}{esc(person(toId).dept)}</Ui><Ui as="button" type={"button"} className={"link"} data-pick-to={""}>{"换人"}</Ui></Ui>
      : <Ui as="button" type={"button"} className={"btn soft sm"} data-pick-to={""}>{icon('user-plus')}{"选择接手同事"}</Ui>;

    const goalsHtml = () => openGoals.length ? <Ui as="div" className={"handover-list"}>
      {joinNodes(openGoals.map(g => {
        const checked = includeHistory || selected.has(g.id);
        return <Ui as="label" className={`handover-item${checked ? ' on' : ''}`} key={g.id}>
          <Ui as="input" type={"checkbox"} data-goal-check={g.id} checked={checked} disabled={includeHistory} />
          <Ui as="div" className={"hi-main"}>
            <Ui as="b">{esc(g.title)}</Ui>
            <Ui as="small" className={"muted"}>{g.parentTitle ? `上级：${esc(g.parentTitle)} · ` : ''}{shortDate(g.startDate)}{"–"}{shortDate(g.endDate)}{g.kind === 'measure' && g.target > 0 ? ` · ${plainUnit(g.value || 0, g.unit)} / ${plainUnit(g.target, g.unit)}` : ''}</Ui>
          </Ui>
          {statusChip({ status: g.status }, { small: true })}
        </Ui>;
      }), '')}
    </Ui> : <Ui as="p" className={"muted small"}>{"该成员当前没有未完成的在途目标。"}</Ui>;

    sheet({
      title: `${reason ? reason + ' · ' : ''}移交 ${esc(user.name)} 的目标`,
      subtitle: '默认仅移交未完成的在途目标，历史已达成与已归档目标保留原负责人归属，避免历史业绩失真',
      wide: true,
      body: <>
        {reason ? <Ui as="div" className={"gap-hint"}>{icon('move-right')}<Ui as="span">{esc(reason)}{"：请核对需要移交的在途目标并指定接手人。"}</Ui></Ui> : null}
        <Ui as="div" className={"field"}>
          <Ui as="span">{"谁来接手继续推进？"}</Ui>
          <Ui as="div" data-handover-to={""}>{toHtml()}</Ui>
        </Ui>
        <Ui as="div" className={"field"}>
          <Ui as="span">{"在途目标清单（共 "}{openGoals.length}{" 项未完成）"}</Ui>
          <Ui as="div" data-handover-goals={""}>{goalsHtml()}</Ui>
        </Ui>
        {historyCount > 0 ? <Ui as="label" className={"toggle-card"} data-history-wrap={""}>
          <Ui as="input" type={"checkbox"} name={"includeHistory"} checked={includeHistory} />
          <Ui as="span">
            {icon('archive')}
            <Ui as="b">{"连同历史已完成/已归档目标一并改挂（共 "}{historyCount}{" 项）"}</Ui>
            <Ui as="small">{"不勾选时，已完成（"}{info.doneCount}{" 项）与已归档（"}{info.archivedCount}{" 项）目标冻结在 "}{esc(user.name)}{" 名下，历史贡献清晰可溯。"}</Ui>
          </Ui>
        </Ui> : null}
      </>,
      footer: <>
        <Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"稍后处理"}</Ui>
        <Ui as="button" type={"submit"} className={"btn primary"} data-handover-submit={""}>{icon('check')}{"确认移交"}</Ui>
      </>,
      onMount: (dialog, close) => {
        const repaint = () => {
          renderInto($('[data-handover-to]', dialog), toHtml());
          renderInto($('[data-handover-goals]', dialog), goalsHtml());
        };
        dialog.addEventListener('click', async e => {
          if (e.target.closest('[data-pick-to]')) {
            const ids = await pickPeople({
              title: `选择接手 ${esc(user.name)} 目标的同事`,
              exclude: [user.id],
              selected: toId ? [toId] : []
            });
            if (ids?.length) {
              toId = ids[0];
              repaint();
            }
          }
        });
        dialog.addEventListener('change', e => {
          const goalInput = e.target.closest('[data-goal-check]');
          if (goalInput) {
            const gid = goalInput.dataset.goalCheck;
            goalInput.checked ? selected.add(gid) : selected.delete(gid);
            repaint();
          }
          if (e.target.name === 'includeHistory') {
            includeHistory = e.target.checked;
            repaint();
          }
        });
        dialog.querySelector('form').addEventListener('submit', async e => {
          e.preventDefault();
          const form = e.currentTarget;
          const btn = $('[data-handover-submit]', dialog);
          if (!toId) return fieldError(form, '请先选择一位在职同事接手。');
          if (!includeHistory && !selected.size) return fieldError(form, '请至少勾选一项在途目标，或勾选连同历史目标一并移交。');
          busy(btn);
          try {
            const payload = includeHistory
              ? { toId }
              : selected.size === openGoals.length
                ? { toId, onlyOpen: true }
                : { toId, goalIds: [...selected] };
            const r = await mutate('POST', `/api/admin/users/${user.id}/handover`, payload);
            doneOk = true;
            toast(`已把 ${r.count} 个目标移交给 ${esc(person(toId).name)}`);
            close('ok');
            if (parentClose) parentClose('ok');
            await loadUsers(ctx);
          } catch (err) {
            fieldError(form, err.message);
            busy(btn, false);
          }
        });
      },
      onClose: () => resolve(doneOk)
    });
  });
}

function deptOptions(selected, {
  allowNone = true,
  noneLabel = '公司直属',
  maxDepth = MAX_DEPT_DEPTH,
  exclude = null
} = {}) {
  const opts = allowNone ? [<Ui as="option" value={""} selected={!!(selected === null || selected === undefined)}>{noneLabel}</Ui>] : [];
  for (const d of flatDepartments({ excludeSubtreeOf: exclude, maxDepth })) {
    opts.push(<Ui as="option" value={d.id} selected={!!(selected === d.id)}>{'\u3000'.repeat(d.depth - 1)}{esc(d.name)}</Ui>);
  }
  return joinNodes(opts, '');
}

// ---------- 成员 ----------
function openUser(user, ctx) {
  const state = {
    managerId: user?.managerId ?? null
  };
  const managerHtml = () => state.managerId ? <Ui as="span" className={"pill"}>{avatar(state.managerId, 'xs')}{esc(person(state.managerId).name)}<Ui as="button" type={"button"} className={"link"} data-pick-manager={""}>{"换人"}</Ui><Ui as="button" type={"button"} className={"link"} data-clear-manager={""}>{"清除"}</Ui></Ui> : <Ui as="button" type={"button"} className={"btn soft sm"} data-pick-manager={""}>{icon('user-plus')}{"选择直属上级"}</Ui>;
  const editable = !user || hasCapability('roles.assign') || user.role === 'member';
  sheet({
    title: user ? `编辑 ${esc(user.name)}` : '添加成员',
    subtitle: !editable ? '此账号由公司负责人维护' : user ? '只改需要改的项，部门变动或离职时可按需移交在途目标' : '手机号作为账号，保存后生成一次性设置密码链接',
    body: <>{user && hasCapability('goals.handover') && user.openGoals ? <Ui as="div" className={"gap-hint handover-hint"}>{icon('move-right')}<Ui as="span">{user.active ? <>{"TA 名下关联 "}<Ui as="b">{user.openGoals}</Ui>{" 个未归档目标。"}</> : <>{"TA 名下还有 "}<Ui as="b">{user.openGoals}</Ui>{" 个目标待处理。"}</>}{"支持按需勾选在途目标批量移交，冻结历史已达成归属。"}</Ui><Ui as="button" type={"button"} className={`btn ${user.active ? 'soft' : 'primary'} sm`} data-handover={""}>{icon('move-right')}{"在途移交向导…"}</Ui></Ui> : ''}{"\n      "}<Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"姓名"}</Ui><Ui as="input" name={"name"} maxLength={"30"} value={esc(user?.name || '')} /></Ui><Ui as="label" className={"field slim"}><Ui as="span">{"职位"}</Ui><Ui as="input" name={"title"} maxLength={"40"} value={esc(user?.title || '')} placeholder={"例如 直播运营"} /></Ui></Ui>{"\n      "}<Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"手机号"}</Ui><Ui as="input" name={"phone"} inputMode={"tel"} maxLength={"20"} value={esc(user?.phone || '')} placeholder={user && !user.phone ? '待成员通过团队入驻链接补绑，或直接录入' : ''} /></Ui></Ui>{"\n      "}<Ui as="label" className={"field"}><Ui as="span">{"所属部门"}</Ui><Ui as="select" name={"departmentId"}>{deptOptions(user?.departmentId ?? null)}</Ui></Ui>{"\n      "}<Ui as="div" className={"field"}><Ui as="span">{"直属上级"}</Ui><Ui as="div" data-manager={""}>{managerHtml()}</Ui><Ui as="small" className={"muted"}>{"上级可以看到下属的目标与进展；团队页也按这条汇报线生成。"}</Ui></Ui>{"\n      "}<Ui as="label" className="field"><Ui as="span">管理角色</Ui><Ui as="select" name="role" defaultValue={user?.role || 'member'} disabled={!hasCapability('roles.assign')}><Ui as="option" value="member">普通成员</Ui><Ui as="option" value="system_admin">系统管理员</Ui><Ui as="option" value="owner">公司负责人</Ui></Ui><Ui as="small" className="muted">业务负责人由部门任命及汇报关系自动产生。管理角色由公司负责人任命。</Ui></Ui>{canSetWorkbench() ? <WorkbenchAccess user={user} /> : null}{user && editable && user.active && user.phone ? <Ui as="button" type="button" className="btn soft" onClick={async () => { if (await confirmSheet({ title: '生成新的设置密码链接？', text: '旧链接将失效，此账号已登录的设备会退出。', ok: '生成链接' })) await activationDialog(user.id, () => loadUsers(ctx)); }}>生成设置密码链接</Ui> : null}{user && editable && !user.active ? <Ui as="button" type="button" className="btn soft" data-reactivate="">恢复账号</Ui> : null}{"\n      "}{user && editable && user.id !== store.me.id && user.active ? <Ui as="div" className={"danger-zone"}><Ui as="button" type={"button"} className={"btn ghost danger"} data-deactivate={""}>{icon('log-out')}{"办理离职（停用账号）"}</Ui><Ui as="small" className={"muted"}>{"停用后自动弹出在途目标移交向导，历史已完成目标保留原归属；直属下属自动改为汇报给 TA 的上级。"}</Ui></Ui> : ''}</>,
    footer: <>{user ? <Ui as="button" type="button" className="btn ghost" data-reload-user="">载入最新资料</Ui> : null}<Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui>{editable ? <Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('check')}{"保存"}</Ui> : null}</>,
    onMount: (dialog, close) => {
      dialog.addEventListener('click', async e => {
        if (e.target.closest('[data-reactivate]')) { try { await mutate('PUT', '/api/users/' + user.id, { version: user.version, active: true }); close('ok'); toast('账号已恢复'); await loadUsers(ctx); } catch (error) { toast(error.message, 'error'); } return; }
        if (e.target.closest('[data-reload-user]')) { await loadUsers(ctx); close('ok'); openUser(s.users.find(u => u.id === user.id), ctx); return; }
        if (e.target.closest('[data-handover]')) {
          await openHandoverWizard(user, ctx, { parentClose: close });
          return;
        }
        if (e.target.closest('[data-pick-manager]')) {
          const ids = await pickPeople({
            title: '选择直属上级',
            exclude: user ? [user.id] : []
          });
          if (ids) state.managerId = ids[0];
          renderInto($('[data-manager]', dialog), managerHtml());
        }
        if (e.target.closest('[data-clear-manager]')) {
          state.managerId = null;
          renderInto($('[data-manager]', dialog), managerHtml());
        }
        if (e.target.closest('[data-deactivate]')) {
          if (!(await confirmSheet({
            title: `为 ${esc(user.name)} 办理离职？`,
            text: `账号会停用并立即退出登录；目标和进展记录完整保留。${user.openGoals ? `下一步可通过移交向导将 TA 的在途目标交给接手同事。` : ''}`,
            ok: '确认离职',
            tone: 'danger'
          }))) return;
          try {
            await mutate('DELETE', `/api/users/${user.id}`, { version: user.version });
            close('ok');
            toast('已办理离职');
            await loadUsers(ctx);
          } catch (error) {
            toast(esc(error.message), 'error');
            return;
          }
          if (hasCapability('goals.handover') && user.openGoals) {
            await openHandoverWizard({ ...user, active: false }, ctx, { reason: '离职交接' });
          }
        }
      });
      dialog.querySelector('form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.currentTarget,
          button = $('[data-submit]', dialog);
        const value = name => $(`[name=${name}]`, dialog).value.trim();
        const nextDeptId = value('departmentId') ? Number(value('departmentId')) : null;
        const deptChanged = Boolean(user && user.active && nextDeptId !== (user.departmentId ?? null));
        const body = {
          name: value('name'),
          title: value('title'),
          phone: value('phone'),
          departmentId: nextDeptId,
          managerId: state.managerId,
          role: value('role'), ...(user?{version:user.version}:{}), ...(canSetWorkbench() ? {workbenchRole: value('workbenchRole'), ...(value('workbenchRole') ? {workbenchAvailable: value('workbenchAvailable') === 'available'} : {})} : {})
        };
        if (!body.name) return fieldError(form, '请填写姓名。');
        busy(button);
        try {
          const saved = await mutate(user ? 'PUT' : 'POST', user ? `/api/users/${user.id}` : '/api/users', body);
          close('ok');
          toast('已保存');
          await loadUsers(ctx);
          if (!user) await activationDialog(saved.id, () => loadUsers(ctx));
          else if (deptChanged && hasCapability('goals.handover') && user.openGoals) {
            await openHandoverWizard({ ...user, departmentId: nextDeptId, managerId: state.managerId }, ctx, { reason: '跨部门调岗交接' });
          }
        } catch (error) {
          fieldError(form, error.message);
          busy(button, false);
        }
      });
    }
  });
}

function membersTab() {
  if (!s.users) return <Ui as="div" className={"loading"}>{icon('orbit')}{"正在加载成员…"}</Ui>;
  const active = s.users.filter(u => u.active);
  const noManager = active.filter(u => !u.managerId && u.role !== 'owner').length;
  const noLogin = active.filter(u => !u.loginConfigured).length;
  const pending = s.users.filter(u => !u.active && u.openGoals);
  const pendingGoals = pending.reduce((n, u) => n + u.openGoals, 0);
  const q = s.q.trim();
  const deptFilterIds = s.dept && !['', 'none', 'inactive'].includes(s.dept) ? deptSubtreeIds(Number(s.dept)) : null;
  const list = s.users.filter(u =>
    (s.dept === '' ? u.active : s.dept === 'inactive' ? !u.active : s.dept === 'none' ? u.active && u.departmentId === null : u.active && deptFilterIds?.has(u.departmentId)) &&
    (!s.workbench || (s.workbench === 'granted' ? u.workbenchRole : s.workbench === 'none' ? !u.workbenchRole : u.workbenchRole === s.workbench)) &&
    (!q || u.name.includes(q) || u.title.includes(q) || (u.deptPath || u.dept).includes(q) || u.phone.includes(q))
  ).sort((a, b) => s.dept === 'inactive' ? (b.openGoals > 0) - (a.openGoals > 0) : 0);
  const withDirectory = s.users.some(u => u.directory?.directManagerId);

  return <>
    <RolesHelp />
    <TeamInvitePanel seq={store.seq} autoOpenTick={s.inviteTick} onChanged={() => loadUsers()} />
    <DirectoryTools
      onImported={() => loadUsers()}
      onOpenInvite={() => { s.inviteTick += 1; s.ctx?.refresh(); }}
      onShowInactive={() => { s.dept = 'inactive'; s.q = ''; s.workbench = ''; s.limit = 40; setPageQuery({dept:'inactive',q:null,limit:null,workbench:null}); s.ctx?.refresh(); }}
    />
    <Ui as="div" className={"admin-stats"}>
      <Ui as="span"><Ui as="b">{active.length}</Ui>{"位在职"}</Ui>
      {canSetWorkbench() ? <span><b>{active.filter(u => u.workbenchRole).length}</b>位已开通创浪屿</span> : null}
      <Ui as="span" className={noManager ? 't-watch' : ''}><Ui as="b">{noManager}</Ui>{"位未设置直属上级"}</Ui>
      <Ui as="span" className={noLogin ? 't-watch' : ''}><Ui as="b">{noLogin}</Ui>{"位未配置登录"}</Ui>
      {pendingGoals ? <Ui as="span" className={"t-watch"}><Ui as="b">{pendingGoals}</Ui>{"个目标待交接"}</Ui> : ''}
    </Ui>{"\n    "}
    {pendingGoals ? <Ui as="div" className={"gap-hint"}>{icon('move-right')}<Ui as="span">{"有 "}{pendingGoals}{" 个目标挂在 "}{pending.length}{" 个已停用的账号上，"}{s.dept === 'inactive' ? '点开下面标着“待交接”的账号' : '点开对应账号'}{"即可按需移交在途目标给在职同事。"}</Ui>{s.dept !== 'inactive' ? <Ui as="button" type={"button"} className={"btn soft sm"} data-act={"show-inactive"}>{"去交接"}</Ui> : ''}</Ui> : ''}{"\n    "}
    {withDirectory && noManager ? <Ui as="div" className={"gap-hint"}>{icon('network')}<Ui as="span">{"通讯录里记录了直属上级，可以一键补到汇报线上（只补空着的，不覆盖已设置的）。"}</Ui><Ui as="button" type={"button"} className={"btn soft sm"} data-act={"apply-directory"}>{"按通讯录补全"}</Ui></Ui> : ''}{"\n    "}
    <Ui as="div" className={"toolbar"}>{"\n      "}
      <Ui as="label" className={"search wide"}>{icon('search')}<Ui as="input" type={"search"} data-keep={"admin-q"} data-input={"admin-search"} placeholder={"搜姓名、职位、部门或手机号"} value={esc(s.q)} aria-label={"搜索成员"} /></Ui>{"\n      "}
      <Ui as="select" data-change={"admin-dept"} aria-label={"按部门筛选"}>
        <Ui as="option" value={""} selected={!!(s.dept === '')}>{"全部在职"}</Ui>
        {joinNodes(flatDepartments().map(d => <Ui as="option" value={d.id} selected={!!(s.dept === String(d.id))}>{'\u3000'.repeat(d.depth - 1)}{esc(d.name)}</Ui>), '')}
        <Ui as="option" value={"none"} selected={!!(s.dept === 'none')}>{"公司直属"}</Ui>
        <Ui as="option" value={"inactive"} selected={!!(s.dept === 'inactive')}>{"已离职"}</Ui>
      </Ui>{"\n      "}
      {canSetWorkbench() ? <Ui as="select" value={s.workbench} data-change="admin-workbench" aria-label="按创浪屿权限筛选">
        <option value="">创浪屿 · 全部权限</option>
        <option value="granted">已分配岗位</option>
        <option value="none">未分配岗位</option>
        {Object.entries(workbenchRoles).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </Ui> : null}
      <Ui as="span" className={"grow"} />
      <Ui as="button" type={"button"} className={"btn primary sm"} data-act={"add-user"}>{icon('user-round-plus')}{"添加成员"}</Ui>{"\n    "}
    </Ui>{"\n    "}
    <Ui as="div" className={"admin-list"}>
      {joinNodes(list.slice(0, s.limit).map(u => <Ui as="button" type={"button"} className={`admin-row${u.active ? '' : ' gone'}`} data-act={"edit-user"} data-id={u.id} data-key={`au-${u.id}`} key={`au-${u.id}`}>{"\n      "}
        {avatar(u.id, 'md')}
        <Ui as="span" className={"ar-name"}>
          <Ui as="b">{esc(u.name)}<Ui as="em" className="tag">{memberRole(u)}</Ui>{u.active ? '' : <Ui as="em" className={"tag muted"}>{"已离职"}</Ui>}{!u.active && u.openGoals ? <Ui as="em" className={"tag warn"}>{u.openGoals}{" 个目标待交接"}</Ui> : ''}</Ui>
          {canSetWorkbench() && u.workbenchRole ? <small>创浪屿 · {workbenchRoles[u.workbenchRole]}{!u.active ? ' · 已停用' : !u.workbenchAvailable ? ' · 暂停接单' : ''}</small> : null}
          <Ui as="small">{esc(u.deptPath || u.dept)}{u.title ? ' · ' + esc(u.title) : ''}</Ui>
        </Ui>{"\n      "}
        <Ui as="span" className={"ar-col"}><Ui as="small" className={"muted"}>{"直属上级"}</Ui>{u.managerId ? `${esc(u.managerName)}` : u.role === 'owner' ? <Ui as="span" className={"muted"}>{"—"}</Ui> : <Ui as="span" className={"t-watch"}>{"未设置"}</Ui>}</Ui>{"\n      "}
        <Ui as="span" className={"ar-col"}><Ui as="small" className={"muted"}>{"登录"}</Ui>{u.loginConfigured ? <Ui as="span">{esc(u.phoneMasked)}</Ui> : u.phone ? <Ui as="span" className={"muted"}>{esc(u.phoneMasked)}{" · 待设密"}</Ui> : <Ui as="span" className={"muted"}>{"未配置"}</Ui>}</Ui>{"\n      "}
        {icon('chevron-right', 'chev')}
      </Ui>), '') || <Ui as="div" className={"soft-empty"}>{icon('search')}<Ui as="span">{"没有符合条件的成员。"}</Ui></Ui>}
    </Ui>{"\n    "}
    {list.length > s.limit ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"admin-more"}>{icon('chevron-down')}{"再显示 "}{Math.min(40, list.length - s.limit)}{" 位（共 "}{list.length}{" 位）"}</Ui> : ''}
  </>;
}

// ---------- 组织（支持最高 5 级） ----------
function openDept(dept, ctx, parentId = null) {
  let managerId = dept?.managerId ?? null;
  const subH = dept ? deptSubtreeHeight(dept.id) : 1;
  const allowedParentDepth = MAX_DEPT_DEPTH - subH;
  const mHtml = () => managerId ? <Ui as="span" className={"pill"}>{avatar(managerId, 'xs')}{esc(person(managerId).name)}<Ui as="button" type={"button"} className={"link"} data-pick={""}>{"换人"}</Ui><Ui as="button" type={"button"} className={"link"} data-clear={""}>{"清除"}</Ui></Ui> : <Ui as="button" type={"button"} className={"btn soft sm"} data-pick={""}>{icon('user-plus')}{"选择负责人"}</Ui>;
  sheet({
    title: dept ? `编辑「${esc(dept.name)}」` : '添加部门',
    subtitle: '支持最高五级部门架构；部门负责人自动能看到本部门（含全部下级部门）成员的目标',
    body: <>
      <Ui as="label" className={"field"}><Ui as="span">{"部门名称"}</Ui><Ui as="input" name={"name"} maxLength={"40"} value={esc(dept?.name || '')} /></Ui>{"\n      "}
      <Ui as="label" className={"field"}><Ui as="span">{"上级部门"}</Ui><Ui as="select" name={"parentId"}>{deptOptions(dept ? dept.parentId : parentId, {
        allowNone: true,
        noneLabel: '无（作为一级部门）',
        maxDepth: allowedParentDepth,
        exclude: dept?.id ?? null
      })}</Ui></Ui>{"\n      "}
      <Ui as="div" className={"field"}><Ui as="span">{"负责人"}</Ui><Ui as="div" data-m={""}>{mHtml()}</Ui></Ui>{"\n      "}
      {dept ? <Ui as="div" className={"danger-zone"}><Ui as="button" type={"button"} className={"btn ghost danger"} data-delete={""}>{icon('x')}{"删除这个部门"}</Ui><Ui as="small" className={"muted"}>{"需要先移走部门里的成员和下级部门。"}</Ui></Ui> : ''}
    </>,
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('check')}{"保存"}</Ui></>,
    onMount: (dialog, close) => {
      dialog.addEventListener('click', async e => {
        if (e.target.closest('[data-pick]')) {
          const ids = await pickPeople({
            title: '选择部门负责人'
          });
          if (ids) managerId = ids[0];
          renderInto($('[data-m]', dialog), mHtml());
        }
        if (e.target.closest('[data-clear]')) {
          managerId = null;
          renderInto($('[data-m]', dialog), mHtml());
        }
        if (e.target.closest('[data-delete]')) {
          if (!(await confirmSheet({
            title: `删除「${esc(dept.name)}」？`,
            text: '停用后可在已停用部门中恢复。',
            ok: '删除',
            tone: 'danger'
          }))) return;
          try {
            await mutate('DELETE', `/api/departments/${dept.id}`, { version: dept.version });
            close('ok');
            toast('已删除');
          } catch (error) {
            toast(esc(error.message), 'error');
          }
        }
      });
      dialog.querySelector('form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.currentTarget,
          button = $('[data-submit]', dialog);
        const name = $('[name=name]', dialog).value.trim(),
          parent = $('[name=parentId]', dialog).value;
        if (!name) return fieldError(form, '请填写部门名称。');
        busy(button);
        try {
          await mutate(dept ? 'PUT' : 'POST', dept ? `/api/departments/${dept.id}` : '/api/departments', {
            name,
            parentId: parent ? Number(parent) : null,
            managerId, ...(dept ? { version: dept.version } : {})
          });
          close('ok');
          toast('已保存');
        } catch (error) {
          fieldError(form, error.message);
          busy(button, false);
        }
      });
    }
  });
}

function orgTab() {
  const people = [...store.people.values()].filter(p => p.active);
  const count = id => people.filter(p => p.departmentId === id).length;
  const rows = flatDepartments().map(d => {
    const sub = d.depth > 1;
    return <Ui as="div" className={`org-row${sub ? ' sub' : ''}`} style={sub ? { '--d': d.depth - 1 } : undefined} data-key={`org-${d.id}`} key={`org-${d.id}`}>{"\n      "}
      <Ui as="span" className={"org-name"}>{sub ? icon('corner-down-right') : icon('building-2')}<Ui as="b">{esc(d.name)}</Ui><Ui as="small">{count(d.id)}{" 人"}</Ui></Ui>{"\n      "}
      <Ui as="span" className={"org-mgr"}>{d.managerId ? <>{avatar(d.managerId, 'xs')}{esc(person(d.managerId).name)}</> : <Ui as="span" className={"muted"}>{"未设置负责人"}</Ui>}</Ui>{"\n      "}
      <Ui as="span" className={"org-act"}>
        {d.depth < MAX_DEPT_DEPTH ? <Ui as="button" type={"button"} className={"btn ghost sm"} data-act={"add-dept"} data-parent={d.id}>{icon('plus')}{"下级部门"}</Ui> : ''}
        <Ui as="button" type={"button"} className={"btn ghost sm"} data-act={"edit-dept"} data-id={d.id}>{icon('pencil')}{"编辑"}</Ui>
      </Ui>
    </Ui>;
  });
  return <>
    <Ui as="p" className={"muted"}>{"支持最多五级部门。部门负责人和“直属上级”两条线都会让上级看到下属的目标。"}</Ui>{"\n    "}
    <Ui as="div" className={"toolbar"}><Ui as="span" className={"grow"} /><Ui as="button" type={"button"} className={"btn primary sm"} data-act={"add-dept"}>{icon('plus')}{"添加一级部门"}</Ui></Ui>{"\n    "}
    <Ui as="div" className={"org-list"}>
      {joinNodes(rows, '')}{"\n    "}
      {people.some(p => p.departmentId === null) ? <Ui as="div" className={"org-row"}><Ui as="span" className={"org-name"}>{icon('crown')}<Ui as="b">{"公司直属"}</Ui><Ui as="small">{count(null)}{" 人"}</Ui></Ui></Ui> : ''}
    </Ui>
  </>;
}

// ---------- 规则 ----------
function rulesTab() {
  const st = store.settings;
  const opt = (name, value, label, hint) => <Ui as="label" className={`choice radio${st[name] === value ? ' on' : ''}`}><Ui as="input" type={"radio"} data-keep={""} name={name} value={value} checked={!!(st[name] === value)} /><Ui as="b">{label}</Ui><Ui as="small">{hint}</Ui></Ui>;
  return <Ui as="form" className={"rules"} data-rules={""}>{"\n    "}<Ui as="fieldset"><Ui as="legend">{icon('eye')}{"谁能看到什么"}</Ui><Ui as="div" className={"choice-row two"}>{"\n      "}{opt('openness', 'path', '按路径可见（推荐）', '每个人看到和自己、自己团队相关的目标路径，以及这些路径的上层方向。')}{"\n      "}{opt('openness', 'open', '公司目标全员公开', '所有人都能看到全部公司目标的拆解；自主目标仍只对相关的人可见。')}</Ui></Ui>{"\n    "}<Ui as="fieldset"><Ui as="legend">{icon('clock')}{"多久没更新算“很久”"}</Ui><Ui as="div" className={"chips"}>{joinNodes([3, 5, 7, 10, 14].map(n => <Ui as="label" className={`chip-btn${st.staleDays === n ? ' on' : ''}`}><Ui as="input" type={"radio"} data-keep={""} name={"staleDays"} value={n} checked={!!(st.staleDays === n)} />{n}{" 天"}</Ui>), '')}</Ui>{"\n      "}<Ui as="small" className={"muted"}>{"超过这个天数没有记进展，卡片上会出现“N 天没更新”的提示（不扣分，只提醒）。负责人周度信心超过此天数也会自动回退为系统线性进度参考。"}</Ui></Ui>{"\n    "}<Ui as="fieldset"><Ui as="legend">{icon('gauge')}{"节奏判断"}</Ui>{"\n      "}<Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"比时间慢超过几个点算“稍慢”"}</Ui><Ui as="select" data-keep={""} name={"healthLine"}>{joinNodes([0, 3, 5, 8, 10].map(n => <Ui as="option" value={n} selected={!!(Math.round(st.healthLine * 100) === n)}>{n}{" 个点"}</Ui>), '')}</Ui></Ui>{"\n        "}<Ui as="label" className={"field slim"}><Ui as="span">{"比时间慢超过几个点算“落后”"}</Ui><Ui as="select" data-keep={""} name={"watchLine"}>{joinNodes([10, 15, 20, 25, 30].map(n => <Ui as="option" value={n} selected={!!(Math.round(st.watchLine * 100) === n)}>{n}{" 个点"}</Ui>), '')}</Ui></Ui></Ui>{"\n      "}<Ui as="small" className={"muted"}>{"例如本月时间过去 50%，完成 42% 就是慢了 8 个点。蓄水期目标可由负责人标注“有把握”校准状态。"}</Ui></Ui>{"\n    "}<Ui as="div" className={"row-btns"}><Ui as="button" type={"button"} className={"btn primary"} data-act={"save-rules"}>{icon('check')}{"保存规则"}</Ui></Ui>{"\n  "}</Ui>;
}

// ---------- 已归档 / 数据 ----------
function archivedTab() {
  if (!s.archived) return <Ui as="div" className={"loading"}>{icon('orbit')}{"正在加载…"}</Ui>;
  if (!s.archived.length) return <Ui as="div" className={"soft-empty"}>{icon('archive')}<Ui as="span">{"还没有归档的目标。"}</Ui></Ui>;
  return <Ui as="div" className={"admin-list"}>{joinNodes(s.archived.map(a => <Ui as="div" className={"admin-row static"} data-key={`ar-${esc(a.id)}`} key={`ar-${esc(a.id)}`}>{icon(a.scope === 'personal' ? 'sprout' : 'target')}{"\n    "}<Ui as="span" className={"ar-name"}><Ui as="b">{esc(a.title)}</Ui><Ui as="small">{a.parentTitle ? `原属「${esc(a.parentTitle)}」 · ` : ''}{a.count > 1 ? `含 ${a.count - 1} 项拆解 · ` : ''}{esc(person(a.archivedBy).name)}{" "}{relTime(a.archivedAt)}{"归档"}</Ui></Ui>{"\n    "}<Ui as="button" type={"button"} className={"btn soft sm"} data-act={"restore-goal"} data-id={esc(a.id)}>{icon('undo-2')}{"恢复"}</Ui></Ui>), '')}</Ui>;
}
function dataTab() { return <DataTools />; }

export default {
  title: () => '设置',
  enter(params, ctx) {
    s.workbench = canSetWorkbench() && ['granted', 'none', ...Object.keys(workbenchRoles)].includes(params.query?.workbench) ? params.query.workbench : '';
    s.q=params.query?.q||'';s.dept=params.query?.dept||'';s.limit=Math.min(1000,Math.max(40,Number(params.query?.limit)||40));
    s.ctx = ctx;
    if (params.query?.show === 'inactive') {
      s.dept = 'inactive';
      s.q = '';
    }
    if (params.tab === 'members' || !params.tab || params.tab === 'org') loadUsers(ctx);
    if (params.tab === 'archived') loadArchived(ctx);
  },
  onStore(kind, params, ctx) {
    s.ctx = ctx;
    if (kind === 'load' && (!params.tab || params.tab === 'members')) loadUsers(ctx);
  },
  render(params, ctx) {
    s.ctx = ctx;
    const tab = visibleTabs().some(([k]) => k === params.tab) ? params.tab : 'members';
    return <Ui as="div" className={"page admin"}>{"\n      "}<Ui as="header" className={"page-head"}><Ui as="div"><Ui as="h1">{"设置"}</Ui><Ui as="p" className={"lead"}>{"成员、组织和规则。改动会实时同步给所有人。"}</Ui></Ui></Ui>{"\n      "}<Ui as="nav" className={"tabs"} aria-label={"设置分类"}>{joinNodes(visibleTabs().map(([k, ic, l]) => <Ui as="a" href={`#/admin/${k}`} className={tab === k ? 'on' : ''}>{icon(ic)}{l}</Ui>), '')}</Ui>{"\n      "}<Ui as="div" className={"tab-body"} data-key={`admin-${tab}`} key={`admin-${tab}`}>{tab === 'members' ? membersTab() : tab === 'org' ? <>{orgTab()}<DepartmentRecovery /></> : tab === 'rules' ? rulesTab() : tab === 'archived' ? archivedTab() : dataTab()}</Ui>{"\n    "}</Ui>;
  },
  actions: {
    'admin-search': (el, e, ctx) => {
      s.q = el.value;
      s.limit = 40;
      setPageQuery({q:s.q,limit:null},true);
      ctx.refresh();
    },
    'admin-dept': (el, e, ctx) => {
      s.dept = el.value;
      s.limit = 40;
      setPageQuery({dept:s.dept,show:null,limit:null});
      ctx.refresh();
    },
    'admin-workbench': (el, e, ctx) => {
      s.workbench = el.value;
      s.limit = 40;
      setPageQuery({workbench:s.workbench,limit:null});
      ctx.refresh();
    },
    'admin-more': (el, e, ctx) => {
      s.limit += 40;
      setPageQuery({limit:s.limit});
      ctx.refresh();
    },
    'add-user': (el, e, ctx) => openUser(null, ctx),
    'show-inactive': (el, e, ctx) => {
      s.dept = 'inactive';
      s.q = '';
      s.limit = 40;
      s.workbench = '';
      setPageQuery({dept:'inactive',q:null,limit:null,workbench:null});
      ctx.refresh();
    },
    'edit-user': (el, e, ctx) => openUser(s.users.find(u => u.id === Number(el.dataset.id)), ctx),
    'add-dept': (el, e, ctx) => openDept(null, ctx, el.dataset.parent ? Number(el.dataset.parent) : null),
    'edit-dept': (el, e, ctx) => openDept(store.departments.find(d => d.id === Number(el.dataset.id)), ctx),
    'apply-directory': async (el, e, ctx) => {
      busy(el);
      try {
        const r = await mutate('POST', '/api/admin/directory-managers', {});
        toast(`已补全 ${r.changed} 条汇报关系`);
        loadUsers(ctx);
      } catch (error) {
        toast(esc(error.message), 'error');
        busy(el, false);
      }
    },
    'save-rules': async (el, e, ctx) => {
      const form = el.closest('form');
      const val = name => form.querySelector(`[name=${name}]:checked, select[name=${name}]`)?.value;
      busy(el);
      try {
        await request('PUT', '/api/settings', {
          openness: val('openness'),
          staleDays: Number(val('staleDays')),
          healthLine: Number(val('healthLine')) / 100,
          watchLine: Number(val('watchLine')) / 100
        });
        await reload();
        toast('规则已保存，所有人的状态会按新规则重新计算');
      } catch (error) {
        toast(esc(error.message), 'error');
      } finally {
        busy(el, false);
      }
    },
    'restore-goal': async (el, e, ctx) => {
      busy(el);
      try {
        await mutate('POST', `/api/goals/${encodeURIComponent(el.dataset.id)}/restore`, {});
        toast('已恢复，目标回到了地图上');
        loadArchived(ctx);
      } catch (error) {
        toast(esc(error.message), 'error');
        busy(el, false);
      }
    }
  }
};
export { shortDate };
