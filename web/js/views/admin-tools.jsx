import React, { useState, useEffect } from 'react';
import { Ui } from '../react-runtime.jsx';
import { get, post, request, apiUrl } from '../api.js';
import { store, hasCapability, reload } from '../store.js';
import { icon, toast, sheet, confirmSheet } from '../ui.jsx';

const time = value => value ? new Date(value).toLocaleString('zh-CN') : '暂无';

const labels = {
  'account.initialize': '初始化负责人',
  'account.login': '登录',
  'account.password': '设置或修改密码',
  'account.activation': '生成设置密码链接',
  'account.team_invite': '生成团队入驻链接',
  'account.team_invite_revoke': '关闭团队入驻链接',
  'account.join': '通过团队链接入驻',
  'account.join_request': '提交入驻申请',
  'account.join_approve': '确认入驻申请',
  'account.join_reject': '驳回入驻申请',
  'account.logout_all': '退出全部设备',
  'account.recovery': '本机恢复账号',
  'user.create': '新增成员',
  'user.update': '修改成员',
  'workbench.assign': '设置创浪屿岗位',
  'workbench.revoke': '撤销创浪屿访问权限',
  'workbench.resume': '恢复创浪屿接单',
  'workbench.pause': '暂停创浪屿接单',
  'user.delete': '停用成员',
  'department.create': '新增部门',
  'department.update': '修改部门',
  'department.delete': '停用部门',
  'department.restore': '恢复部门',
  'directory.preview': '预览通讯录',
  'directory.initialize': '导入通讯录',
  'directory.sync': '同步通讯录',
  'directory.managers': '补全汇报关系',
  'settings.update': '调整规则',
  'goal.handover': '交接目标',
  'backup.create': '创建备份',
  'backup.failed': '备份失败',
  'backup.download': '下载备份'
};

const summaryLabels = {
  contacts: '在职成员',
  newUsers: '新增账号',
  matchedUsers: '匹配已有账号',
  updatedCount: '信息或架构变更',
  newDepartments: '新增部门',
  deactivatedCount: '停用账号',
  pendingLogin: '待配置登录',
  phonelessPendingCount: '未填手机号',
  withSupervisor: '包含直属上级',
  unresolvedSupervisors: '上级未匹配',
  reportingLines: '同步汇报关系',
  syncedDeptManagers: '同步部门负责人',
  goalsOwnedByArchived: '待交接目标'
};

async function copyText(text, successMsg = '已复制到剪贴板') {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.focus();
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) throw new Error();
    }
    toast(successMsg);
  } catch {
    toast('浏览器限制自动复制，请手动选中复制。', 'error');
  }
}

export async function activationDialog(userId, refresh) {
  try {
    const { result } = await post('/api/admin/users/' + userId + '/activation', {});
    const link = location.origin + result.path;
    sheet({
      title: '把设置密码链接交给成员',
      subtitle: '30 分钟内有效，仅能使用一次。重新生成后旧链接立即失效。',
      body: <Ui as="div">
        <Ui as="label" className="field">
          <Ui as="span">一次性设置密码链接</Ui>
          <Ui as="input" className="activation-link" value={link} readOnly onFocus={e => e.currentTarget.select()} />
        </Ui>
        <Ui as="p" className="muted small">请通过你认可的渠道发送给本人。链接失效后，可在成员资料中重新生成。</Ui>
      </Ui>,
      footer: <>
        <Ui as="button" type="button" className="btn ghost" data-close="">完成</Ui>
        <Ui as="button" type="button" className="btn primary" onClick={() => copyText(link, '链接已复制')}>复制链接</Ui>
      </>
    });
    refresh?.();
  } catch (e) {
    toast(e.message, 'error');
  }
}

export function RolesHelp() {
  return <Ui as="details" className="admin-details">
    <Ui as="summary">角色与权限说明</Ui>
    <Ui as="div" className="admin-section">
      <Ui as="p">公司负责人负责全公司目标、管理任命、规则和完整备份；系统管理员维护普通账号、组织和导入，业务可见范围仍由本人团队关系决定。</Ui>
      <Ui as="p" className="muted">业务负责人由部门负责人或直属上级关系自动产生，可管理相关团队目标；成员负责本人目标与协作。只有公司负责人可以任命管理角色，至少保留一位在职公司负责人。涉及扩大系统管理员本人团队范围的任命，请由公司负责人操作。</Ui>
    </Ui>
  </Ui>;
}

const CLOSED_REASON_TEXT = {
  completed: '全部待入驻成员已完成激活，上轮链接已自动关闭。',
  issuer_unavailable: '原链接创建者已停用或不再有成员管理权限，请重新生成入驻链接。',
  auto_circuit_breaker: '检测到连续异常核验，系统已自动熔断关闭上轮链接，请重新生成新链接与入驻码。',
  expired: '上轮团队入驻链接已到期自动失效。',
  manual: '团队入驻链接已手动关闭。'
};

export function TeamInvitePanel({ seq = 0, autoOpenTick = 0, onChanged }) {
  const detailsRef = React.useRef(null);
  const [state, setState] = useState(null);
  const [hours, setHours] = useState(48);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (store.demo || !hasCapability('members.manage')) return;
    try {
      const res = await get('/api/admin/team-invite');
      setState(res);
      if (res.pendingRequests?.length > 0 && detailsRef.current) detailsRef.current.open = true;
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }

  useEffect(() => { load(); }, [seq]);
  useEffect(() => {
    if (autoOpenTick > 0) {
      if (detailsRef.current) {
        detailsRef.current.open = true;
        detailsRef.current.scrollIntoView?.({ block: 'nearest' });
      }
      (async () => {
        try {
          const cur = await get('/api/admin/team-invite');
          if (!cur.activeInvite) {
            await post('/api/admin/team-invite', { hours: 48 });
            toast('已生成团队统一入驻链接与 6 位入驻码');
          }
          await load();
        } catch (e) {
          setError(e.message);
        }
      })();
    }
  }, [autoOpenTick]);

  if (store.demo || !hasCapability('members.manage')) return null;

  const active = state?.activeInvite || null;
  const pendingReqs = state?.pendingRequests || [];
  const pendingCount = state?.pendingLoginCount || 0;
  const fullLink = active ? location.origin + active.path : '';
  const groupMessage = active
    ? `【目标共创台 · 团队入驻邀请】\n1. 打开入驻链接：${fullLink}\n2. 输入 6 位入驻码：${active.code}\n3. 填写本人姓名、11 位手机号并设置密码即可入驻（花名册未预留手机号的同学提交后，管理员一键确认即刻生效）。`
    : '';

  return <details ref={detailsRef} className="admin-details team-invite-details">
    <Ui as="summary">
      团队统一入驻链接
      {pendingReqs.length > 0 ? <Ui as="em" className="tag warn">{pendingReqs.length} 条待确认入驻</Ui> : null}
      {active ? <Ui as="em" className="tag ok">生效中</Ui> : pendingCount > 0 ? <Ui as="em" className="tag muted">{pendingCount} 人待入驻</Ui> : null}
    </Ui>
    <Ui as="div" className="admin-section invite-section">
      <Ui as="p" className="muted">
        生成一条可发到飞书或企微内部群的统一链接与 6 位动态入驻码。入驻页采用零架构暴露设计（核验前不回显任何公司名称、部门或名单）：已预留手机号的成员核验后直接登录；未预留手机号的成员提交后在此一键确认生效。
      </Ui>

      {pendingReqs.length > 0 ? <Ui as="div" className="join-req-box" data-join-requests="">
        <Ui as="div" className="join-req-head">
          <Ui as="div">
            <Ui as="b">{icon('user-plus')}待确认入驻申请（{pendingReqs.length}）</Ui>
            <Ui as="small" className="muted">花名册未预留手机号的成员已提交本人手机号与加密密码，确认后即可登录</Ui>
          </Ui>
          <Ui as="button" type="button" className="btn primary sm" data-approve-all="" disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try {
              const { result } = await post('/api/admin/join-requests/approve', { approveAll: true });
              toast(`已确认通过 ${result.approvedCount} 位成员${result.skippedAmbiguous ? `（${result.skippedAmbiguous} 条存在重号冲突需单独核对）` : ''}`);
              await reload();
              await load();
              onChanged?.();
            } catch (e) { setError(e.message); } finally { setBusy(false); }
          }}>{icon('check')}一键全部通过</Ui>
        </Ui>
        <Ui as="div" className="join-req-list">
          {pendingReqs.map(req => <Ui as="div" className="join-req-row" key={req.id} data-req-row={req.id}>
            <Ui as="div" className="jr-main">
              <Ui as="b">
                {req.name}
                <Ui as="em" className="tag muted">{req.dept}{req.title ? ' · ' + req.title : ''}</Ui>
                {req.ambiguous ? <Ui as="em" className="tag warn">{req.phoneTaken ? '手机号已被占用' : '多条申请待核对'}</Ui> : null}
              </Ui>
              <Ui as="small" className="muted">申请绑定手机号：<Ui as="b" className="jr-phone">{req.phone}</Ui> · 提交于 {time(req.createdAt)}</Ui>
            </Ui>
            <Ui as="div" className="jr-actions">
              <Ui as="button" type="button" className="btn soft sm" disabled={busy || req.phoneTaken} onClick={async () => {
                setBusy(true); setError('');
                try {
                  await post('/api/admin/join-requests/approve', { id: req.id });
                  toast(`已确认 ${req.name} 的入驻申请`);
                  await reload();
                  await load();
                  onChanged?.();
                } catch (e) { setError(e.message); } finally { setBusy(false); }
              }}>通过</Ui>
              <Ui as="button" type="button" className="btn ghost danger sm" disabled={busy} onClick={async () => {
                setBusy(true); setError('');
                try {
                  await post(`/api/admin/join-requests/${req.id}/reject`, {});
                  toast(`已驳回 ${req.name} 的该条申请`);
                  await load();
                } catch (e) { setError(e.message); } finally { setBusy(false); }
              }}>驳回</Ui>
            </Ui>
          </Ui>)}
        </Ui>
      </Ui> : null}

      {active ? <Ui as="div" className="invite-active-card" data-team-invite-active="">
        <Ui as="div" className="invite-grid">
          <Ui as="label" className="field">
            <Ui as="span">团队统一入驻链接</Ui>
            <Ui as="input" className="activation-link" data-invite-link="" value={fullLink} readOnly onFocus={e => e.currentTarget.select()} />
          </Ui>
          <Ui as="div" className="invite-code-box">
            <Ui as="span">6 位动态入驻码</Ui>
            <Ui as="b" data-invite-code="">{active.code}</Ui>
          </Ui>
        </Ui>
        <Ui as="p" className="muted small">
          有效至 {time(active.expiresAt)} · 异常核验熔断保护 {active.failures}/{active.maxFailures} 次 · 全员激活后自动关闭
          {state?.phonelessPendingCount ? ` · 含 ${state.phonelessPendingCount} 位未填手机号成员可通过此链接补绑` : ''}
        </Ui>
        <Ui as="div" className="row-btns">
          <Ui as="button" type="button" className="btn primary sm" onClick={() => copyText(groupMessage, '群邀请文案已复制，可直接发到团队群')}>{icon('sparkles')}复制群邀请文案（含入驻码）</Ui>
          <Ui as="button" type="button" className="btn soft sm" onClick={() => copyText(fullLink, '入驻链接已复制')}>仅复制链接</Ui>
          <Ui as="button" type="button" className="btn ghost sm" disabled={busy} onClick={async () => {
            if (!await confirmSheet({ title: '重置团队入驻链接与入驻码？', text: '旧链接和旧 6 位入驻码将立即失效，需把新口令同步到团队群。', ok: '确认重置' })) return;
            setBusy(true); setError('');
            try {
              await post('/api/admin/team-invite', { hours });
              toast('已重新生成链接与 6 位入驻码');
              await load();
            } catch (e) { setError(e.message); } finally { setBusy(false); }
          }}>{icon('refresh-cw')}重置口令</Ui>
          <Ui as="button" type="button" className="btn ghost danger sm" disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try {
              await request('DELETE', '/api/admin/team-invite', {});
              toast('团队入驻链接已关闭');
              await load();
            } catch (e) { setError(e.message); } finally { setBusy(false); }
          }}>关闭链接</Ui>
        </Ui>
      </Ui> : <Ui as="div" className="invite-empty-bar">
        {state?.lastClosedReason && CLOSED_REASON_TEXT[state.lastClosedReason] ? <Ui as="p" className="muted small">{CLOSED_REASON_TEXT[state.lastClosedReason]}</Ui> : null}
        <Ui as="div" className="invite-create-row">
          <Ui as="select" aria-label="入驻链接有效期" value={hours} onChange={e => setHours(Number(e.target.value))}>
            <Ui as="option" value={24}>24 小时有效</Ui>
            <Ui as="option" value={48}>48 小时有效（推荐）</Ui>
            <Ui as="option" value={168}>7 天有效</Ui>
          </Ui>
          <Ui as="button" type="button" className="btn primary sm" data-generate-team-invite="" disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try {
              await post('/api/admin/team-invite', { hours });
              toast('已生成团队统一入驻链接与 6 位入驻码');
              await load();
            } catch (e) { setError(e.message); } finally { setBusy(false); }
          }}>{icon('sparkles')}生成团队入驻链接</Ui>
        </Ui>
      </Ui>}
      {error ? <Ui as="p" className="form-error" role="alert">{error}</Ui> : null}
    </Ui>
  </details>;
}

const DEFAULT_SYNC_OPTIONS = {
  overwriteManagers: true,
  syncTitles: true,
  syncDepartmentManagers: true,
  deactivateMissing: false
};

export function DirectoryTools({ onImported, onOpenInvite, onShowInactive } = {}) {
  const [fileData, setFileData] = useState(null);
  const [options, setOptions] = useState(DEFAULT_SYNC_OPTIONS);
  const [preview, setPreview] = useState(null);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function runPreview(base64Content, nextOptions) {
    setLoading(true);
    setError('');
    try {
      const res = await post('/api/admin/directory/preview', { content: base64Content, options: nextOptions });
      setPreview(res.result);
    } catch (e) {
      setPreview(null);
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  function toggleOption(key, checked) {
    const next = { ...options, [key]: checked };
    setOptions(next);
    if (fileData) runPreview(fileData, next);
  }

  const changes = preview?.summary?.changes;

  return <Ui as="details" className="admin-details">
    <Ui as="summary">导入成员通讯录</Ui>
    <Ui as="div" className="admin-section">
      <Ui as="p" className="muted">
        支持飞书导出的通讯录或标准模板（XLSX，最多 500 人、文件不超过 5 MB）。支持最多五级部门路径、未填手机号成员、多部门主部门提取及组织架构与汇报线增量同步；执行前自动创建数据库备份，不改变既有目标与进展流水。
      </Ui>
      <Ui as="div" className="row-btns">
        <Ui as="a" className="btn ghost sm" href={apiUrl('/api/admin/directory/template')} download>下载空白模板</Ui>
      </Ui>

      <Ui as="div" className="sync-options" role="group" aria-label="增量同步策略">
        <Ui as="label" className="sync-opt">
          <Ui as="input" type="checkbox" checked={options.overwriteManagers} disabled={loading} onChange={e => toggleOption('overwriteManagers', e.target.checked)} />
          <Ui as="span"><Ui as="b">同步更新已有直属上级</Ui><Ui as="small">按表内最新汇报关系更新调岗上级；不勾选则只补空值</Ui></Ui>
        </Ui>
        <Ui as="label" className="sync-opt">
          <Ui as="input" type="checkbox" checked={options.syncTitles} disabled={loading} onChange={e => toggleOption('syncTitles', e.target.checked)} />
          <Ui as="span"><Ui as="b">同步更新职务名称</Ui><Ui as="small">表内职务变化时同步刷新成员头衔</Ui></Ui>
        </Ui>
        <Ui as="label" className="sync-opt">
          <Ui as="input" type="checkbox" checked={options.syncDepartmentManagers} disabled={loading} onChange={e => toggleOption('syncDepartmentManagers', e.target.checked)} />
          <Ui as="span"><Ui as="b">同步部门负责人</Ui><Ui as="small">识别飞书“部门负责人”列自动设置对应部门负责人</Ui></Ui>
        </Ui>
        <Ui as="label" className="sync-opt">
          <Ui as="input" type="checkbox" checked={options.deactivateMissing} disabled={loading} onChange={e => toggleOption('deactivateMissing', e.target.checked)} />
          <Ui as="span"><Ui as="b">停用不在表内的在职成员</Ui><Ui as="small">仅上传全公司完整花名册时勾选；表内标“离职/已停用”会自动停用</Ui></Ui>
        </Ui>
      </Ui>

      <Ui as="label" className="field">
        <Ui as="span">选择通讯录并预览</Ui>
        <Ui as="input" type="file" accept=".xlsx" disabled={loading} onChange={async e => {
          const file = e.currentTarget.files[0];
          if (!file) return;
          setError(''); setReport(null); setPreview(null);
          if (file.size > 5 * 1024 * 1024) { setError('文件不能超过 5 MB。'); return; }
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
          const b64 = btoa(binary);
          setFileData(b64);
          await runPreview(b64, options);
        }} />
      </Ui>

      {loading ? <Ui as="p" role="status">正在解析并比对通讯录差异，请稍候…</Ui> : null}

      {preview ? <Ui as="div" className="sync-preview-card" data-sync-preview="">
        <Ui as="h3">导入预览</Ui>
        <Ui as="p" className="admin-report">
          {Object.entries(summaryLabels).filter(([key]) => preview.summary[key] !== undefined && preview.summary[key] !== 0 || ['contacts', 'newUsers', 'matchedUsers', 'newDepartments'].includes(key)).map(([key, label]) => label + '：' + (preview.summary[key] ?? 0)).join('；')}
        </Ui>

        {changes ? <Ui as="div" className="sync-diff-blocks">
          {(changes.newDepartmentPaths?.length > 0 || changes.reparentedDepartments?.length > 0) ? <Ui as="div" className="sync-diff-group">
            <Ui as="b">组织架构变更</Ui>
            <Ui as="ul">
              {changes.reparentedDepartments?.map(d => <Ui as="li" key={'mv-' + d.id}>部门路径迁移：{d.name}（{d.from} → {d.to}）</Ui>)}
              {changes.newDepartmentPaths?.map(p => <Ui as="li" key={'nd-' + p}>新增部门：{p}</Ui>)}
            </Ui>
          </Ui> : null}

          {changes.addedUsers?.length > 0 ? <Ui as="div" className="sync-diff-group">
            <Ui as="b">新增成员（{changes.addedUsers.length} 人）</Ui>
            <Ui as="ul">
              {changes.addedUsers.slice(0, 15).map((u, idx) => <Ui as="li" key={'add-' + idx}>
                {u.name} · {u.deptPath}{u.title ? ` · ${u.title}` : ''}{u.managerName ? ` · 上级 ${u.managerName}` : ''}（{u.hasPhone ? u.phoneMasked : '未填手机号，可通过团队链接补绑'}）
              </Ui>)}
              {changes.addedUsers.length > 15 ? <Ui as="li" className="muted">…等共 {changes.addedUsers.length} 位新增成员</Ui> : null}
            </Ui>
          </Ui> : null}

          {changes.updatedUsers?.length > 0 ? <Ui as="div" className="sync-diff-group">
            <Ui as="b">成员归属与汇报线更新（{changes.updatedUsers.length} 人）</Ui>
            <Ui as="ul">
              {changes.updatedUsers.slice(0, 15).map(u => <Ui as="li" key={'up-' + u.id}>
                {u.name}：{u.diffs.map(d => `${d.label} ${d.from} → ${d.to}`).join('；')}
                {u.openGoals && u.diffs.some(d => d.field === 'dept') ? `（关联 ${u.openGoals} 个在途目标）` : ''}
              </Ui>)}
              {changes.updatedUsers.length > 15 ? <Ui as="li" className="muted">…等共 {changes.updatedUsers.length} 位成员更新</Ui> : null}
            </Ui>
          </Ui> : null}

          {changes.departedUsers?.length > 0 ? <Ui as="div" className="sync-diff-group">
            <Ui as="b">离职与不在表内成员（{changes.departedUsers.length} 人）</Ui>
            <Ui as="ul">
              {changes.departedUsers.slice(0, 15).map(u => <Ui as="li" key={'dep-' + u.id}>
                {u.name}（{u.dept} · {u.reason}）— {u.willDeactivate ? `将停用账号${u.openGoals ? `，${u.openGoals} 个在途目标待交接` : ''}` : '保持在职（未勾选停用缺席成员）'}
              </Ui>)}
            </Ui>
          </Ui> : null}

          {(changes.multiDeptUsers?.length > 0 || changes.unresolvedDetails?.length > 0) ? <Ui as="p" className="muted small">
            {changes.multiDeptUsers?.length ? `兼任多部门已取首部门为主部门：${changes.multiDeptUsers.slice(0, 6).join('、')}${changes.multiDeptUsers.length > 6 ? ' 等' : ''}。 ` : ''}
            {changes.unresolvedDetails?.length ? `直属上级不在表内已跳过汇报线设置：${changes.unresolvedDetails.slice(0, 5).join('、')}。` : ''}
          </Ui> : null}
        </Ui> : null}

        <Ui as="p" className="muted small">预览有效至 {time(preview.expiresAt)}。组织发生变化时需要重新预览。正式导入前自动备份。</Ui>
        <Ui as="button" type="button" className="btn primary" disabled={loading} onClick={async () => {
          if (!await confirmSheet({ title: '确认导入这些成员？', text: '将按预览同步更新组织架构、账号与汇报线，执行前自动创建完整备份。', ok: '确认导入' })) return;
          setLoading(true); setError('');
          try {
            const applied = (await post('/api/admin/directory/' + preview.id + '/apply', { options })).result.report;
            setReport(applied);
            setPreview(null);
            await reload();
            onImported?.(applied);
            toast(applied.pendingLogin > 0 ? '组织与成员已同步，可一键生成团队统一入驻链接' : '组织与成员已同步完成');
          } catch (e) {
            setError(e.message);
            if (e.status === 409) setPreview(null);
          } finally {
            setLoading(false);
          }
        }}>确认导入</Ui>
      </Ui> : null}

      {report ? <Ui as="div" className="sync-report-card" role="status">
        <Ui as="h3">导入完成</Ui>
        <Ui as="p" className="admin-report">
          {Object.entries(summaryLabels).filter(([key]) => report[key] !== undefined && (report[key] !== 0 || ['contacts', 'newUsers', 'matchedUsers'].includes(key))).map(([key, label]) => label + '：' + report[key]).join('；')}
        </Ui>
        <Ui as="div" className="row-btns">
          {!store.demo && report.pendingLogin > 0 && onOpenInvite ? <Ui as="button" type="button" className="btn primary sm" onClick={onOpenInvite}>{icon('sparkles')}生成团队统一入驻链接（{report.pendingLogin} 人待入驻）</Ui> : null}
          {(report.goalsOwnedByArchived > 0 || report.deactivatedUsers?.some(u => u.openGoals > 0)) && onShowInactive ? <Ui as="button" type="button" className="btn soft sm" onClick={onShowInactive}>{icon('move-right')}去交接离职成员在途目标</Ui> : null}
          <Ui as="button" type="button" className="btn ghost sm" onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = '通讯录导入报告.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>下载导入报告</Ui>
        </Ui>
      </Ui> : null}

      {error ? <Ui as="p" className="form-error" role="alert">{error}</Ui> : null}
    </Ui>
  </Ui>;
}

function buildIndentedDepts(departments, excludeId = null, maxDepth = 4) {
  const out = [];
  const walk = (parentId, depth) => {
    if (depth > maxDepth) return;
    for (const d of departments.filter(x => (x.parentId ?? null) === parentId && x.id !== excludeId)) {
      out.push({ id: d.id, label: `${'\u3000'.repeat(depth - 1)}${d.name}` });
      walk(d.id, depth + 1);
    }
  };
  walk(null, 1);
  return out;
}

export function DepartmentRecovery() {
  const [items, setItems] = useState(null), [error, setError] = useState('');
  async function load() {
    try { setItems((await get('/api/admin/departments/inactive')).items); setError(''); }
    catch (e) { setError(e.message); }
  }
  return <Ui as="details" className="admin-details" onToggle={e => { if (e.currentTarget.open) load(); }}>
    <Ui as="summary">已停用部门</Ui>
    <Ui as="div" className="admin-section">
      {items?.length === 0 ? <Ui as="p" className="muted">没有已停用的部门。</Ui> : null}
      {items?.map(item => <Ui as="div" className="org-row" key={item.id}>
        <Ui as="b">{item.name}</Ui><Ui as="span" className="grow" />
        <Ui as="button" type="button" className="btn soft sm" onClick={() => sheet({
          title: '恢复部门',
          body: <>
            <Ui as="label" className="field"><Ui as="span">部门名称</Ui><Ui as="input" name="name" defaultValue={item.name} maxLength={40} /></Ui>
            <Ui as="label" className="field">
              <Ui as="span">上级部门</Ui>
              <Ui as="select" name="parentId" defaultValue={item.parentId || ''}>
                <Ui as="option" value="">无（一级部门）</Ui>
                {buildIndentedDepts(store.departments, item.id, 4).map(d => <Ui as="option" key={d.id} value={d.id}>{d.label}</Ui>)}
              </Ui>
            </Ui>
            <Ui as="p" className="form-error" role="alert" hidden />
          </>,
          footer: <>
            <Ui as="button" type="button" className="btn ghost" data-close="">取消</Ui>
            <Ui as="button" type="submit" className="btn primary">恢复</Ui>
          </>,
          onMount: (dialog, close) => dialog.querySelector('form').addEventListener('submit', async e => {
            e.preventDefault();
            const f = e.currentTarget;
            try {
              await post('/api/departments/' + item.id + '/restore', { version: item.version, name: f.name.value, parentId: f.parentId.value ? Number(f.parentId.value) : null });
              close('ok');
              await reload();
              load();
              toast('部门已恢复');
            } catch (e) {
              const box = f.querySelector('.form-error');
              box.hidden = false;
              box.textContent = e.message;
            }
          })
        })}>恢复</Ui>
      </Ui>)}
      {error ? <Ui as="p" className="form-error" role="alert">{error}</Ui> : null}
    </Ui>
  </Ui>;
}

export function DataTools() {
  const [status, setStatus] = useState(null), [backups, setBackups] = useState([]), [logs, setLogs] = useState([]), [next, setNext] = useState(null), [filters, setFilters] = useState({}), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function load() {
    try {
      setStatus(await get('/api/admin/status'));
      if (hasCapability('backup.manage')) setBackups((await get('/api/admin/backups')).items);
    } catch (e) { setError(e.message); }
  }
  async function query(before) {
    try {
      const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
      if (before) params.set('before', before);
      const r = await get('/api/admin/audit?' + params);
      setLogs(before ? previous => [...previous, ...r.items] : r.items);
      setNext(r.next);
      setError('');
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); query(); }, []);
  return <Ui as="div">
    <Ui as="section" className="admin-section">
      <Ui as="h2">运行状态</Ui>
      <Ui as="p" className="muted">{status ? `${status.mode === 'formal' ? '正式使用' : '体验演示'} · 数据库${status.database} · 版本 ${status.version} · 已运行 ${Math.floor(status.uptimeSeconds / 60)} 分钟` : '正在读取状态…'}</Ui>
      <Ui as="p" className="muted">最近备份：{status?.lastBackup ? `${time(status.lastBackup.at)} · ${status.lastBackup.status === 'ready' ? '成功' : '失败'}` : '暂无'}</Ui>
      <Ui as="button" type="button" className="btn ghost sm" onClick={load}>刷新状态</Ui>
    </Ui>
    {hasCapability('backup.manage') ? <Ui as="details" className="admin-details" open>
      <Ui as="summary">备份与恢复</Ui>
      <Ui as="div" className="admin-section">
        <Ui as="p" className="muted">备份包含本模式的成员、目标、进展和操作记录。恢复请由服务器管理员使用独立库验证工具操作。</Ui>
        <Ui as="button" type="button" className="btn primary sm" disabled={busy} onClick={async () => {
          setBusy(true); setError('');
          try {
            const r = (await post('/api/admin/backups', {})).result;
            if (r.status !== 'ready') setError(r.error);
            else toast('备份已创建，可以下载');
            await load();
          } catch (e) { setError(e.message); } finally { setBusy(false); }
        }}>{busy ? '正在备份…' : '创建备份'}</Ui>
        <Ui as="div" className="admin-table-wrap">
          <Ui as="table" className="admin-table">
            <Ui as="thead"><Ui as="tr"><Ui as="th">时间</Ui><Ui as="th">状态</Ui><Ui as="th">操作</Ui></Ui></Ui>
            <Ui as="tbody">{backups.map(row => <Ui as="tr" key={row.id}><Ui as="td">{time(row.at)}</Ui><Ui as="td">{row.status === 'ready' ? `${Math.ceil(row.bytes / 1024)} KB` : row.error}</Ui><Ui as="td">{row.status === 'ready' ? <Ui as="a" className="link" href={apiUrl('/api/admin/backups/' + row.id + '/download')} download>下载备份</Ui> : null}</Ui></Ui>)}</Ui>
          </Ui>
        </Ui>
        {!backups.length ? <Ui as="p" className="muted">还没有备份记录。</Ui> : null}
      </Ui>
    </Ui> : null}
    <Ui as="details" className="admin-details" open>
      <Ui as="summary">操作日志</Ui>
      <Ui as="div" className="admin-section">
        <Ui as="form" className="admin-filter" onSubmit={e => { e.preventDefault(); query(); }}>
          <Ui as="label">开始日期<Ui as="input" type="date" aria-label="日志开始日期" onChange={e => setFilters({ ...filters, from: e.target.value })} /></Ui>
          <Ui as="label">结束日期<Ui as="input" type="date" aria-label="日志结束日期" onChange={e => setFilters({ ...filters, to: e.target.value })} /></Ui>
          <Ui as="select" aria-label="操作人" onChange={e => setFilters({ ...filters, actor: e.target.value })}>
            <Ui as="option" value="">全部操作人</Ui>
            {[...store.people.values()].map(p => <Ui as="option" key={p.id} value={p.id}>{p.name}</Ui>)}
          </Ui>
          <Ui as="select" aria-label="操作类型" onChange={e => setFilters({ ...filters, action: e.target.value })}>
            <Ui as="option" value="">全部操作类型</Ui>
            {Object.entries(labels).map(([value, label]) => <Ui as="option" key={value} value={value}>{label}</Ui>)}
          </Ui>
          <Ui as="button" type="submit" className="btn soft sm">查询</Ui>
        </Ui>
        <Ui as="div" className="admin-table-wrap">
          <Ui as="table" className="admin-table audit-table">
            <Ui as="thead"><Ui as="tr"><Ui as="th">时间</Ui><Ui as="th">操作人</Ui><Ui as="th">操作</Ui><Ui as="th">对象</Ui></Ui></Ui>
            <Ui as="tbody">{logs.map(row => <Ui as="tr" key={row.id}><Ui as="td">{time(row.at)}</Ui><Ui as="td">{row.actorName}</Ui><Ui as="td">{labels[row.action] || '业务操作'}</Ui><Ui as="td">{row.subjectLabel}</Ui></Ui>)}</Ui>
          </Ui>
        </Ui>
        {!logs.length ? <Ui as="p" className="muted">没有符合条件的记录。</Ui> : null}
        {next ? <Ui as="button" type="button" className="btn ghost sm" onClick={() => query(next)}>加载更多记录</Ui> : null}
      </Ui>
    </Ui>
    <Ui as="p" className="muted small">密码只保存加盐哈希。账号停用会撤销登录，目标与进展历史继续保留。</Ui>
    {error ? <Ui as="p" className="form-error" role="alert">{error}</Ui> : null}
  </Ui>;
}
