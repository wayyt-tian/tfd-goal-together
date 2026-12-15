import React, {useState, useRef, useEffect} from 'react';
import {children, goal, isAdmin, mutate, person, store, subscribe, teamSet, reload} from './store.js';
import {get} from './api.js';
import {monthName, monthBounds, shiftMonth, overlapsMonth} from './period.js';
import {pickPeople, uid} from './pickers.jsx';
import {confirmSheet, icon, num, period, sheet, toast} from './ui.jsx';
import '../css/cycles.css';

export const canReuse = g => Boolean(g && !g.parentId && g.perms.core && !g.context && shiftMonth(g.endDate.slice(0, 7), 1));
export function previousPlans(month) {
  const previous = shiftMonth(month, -1);
  return [...store.goals.values()].filter(g => canReuse(g) && g.endDate.slice(0, 7) === previous)
    .sort((a,b) => Number(b.scope === 'company') - Number(a.scope === 'company') || a.title.localeCompare(b.title, 'zh'));
}

function PlanChooser({month, choose}) {
  const [query, setQuery] = useState('');
  const options = previousPlans(month).filter(g => (g.title + person(g.ownerId).name).includes(query.trim()));
  return <>
    <label className="search">{icon('search')}<input type="search" aria-label="搜索上月目标" placeholder="搜目标或负责人" value={query} onChange={e => setQuery(e.target.value)} /></label>
    <div className="plan-options">
      {options.map(g => <button type="button" key={g.id} onClick={() => choose(g.id)}>
        <span><b>{g.title}</b><small>{g.scope === 'company' ? '公司目标' : '自主目标'} · {person(g.ownerId).name} · {period(g)}</small></span>
        {icon('chevron-right')}
      </button>)}
      {!options.length && <p className="muted">没有找到可复用的上月目标。</p>}
    </div>
  </>;
}

export function openReuse(id, month) {
  if (!id) {
    let selected;
    const picker = sheet({
      title: '沿用上月目标',
      subtitle: '选一个上月结束的目标，调整后生成' + monthName(month) + '计划。',
      body: <PlanChooser month={month} choose={value => {selected = value; picker.close('ok');}} />,
      onClose: () => { if (selected) openReuse(selected, month); }
    });
    picker.dialog.querySelector('form').addEventListener('submit', event => event.preventDefault());
    return;
  }
  const source = goal(id);
  if (!canReuse(source)) return toast('这个目标已不可复用，请刷新查看。', 'error');
  const first = shiftMonth(source.endDate.slice(0, 7), 1);
  let confirming = false;
  async function dismiss(next) {
    const {dialog, close} = view;
    const editor = dialog.querySelector('.plan-editor');
    if (confirming || editor?.getAttribute('aria-busy') === 'true') return;
    if (editor?.dataset.adjusted === 'true') {
      confirming = true;
      const discard = await confirmSheet({
        title: '放弃这次调整？', text: '关闭后，本次修改的分工、路径和数字都不会保存。原目标不受影响。', ok: '放弃调整', tone: 'danger'
      });
      confirming = false;
      if (!discard || !dialog.open) return;
    }
    close('cancel');
    next?.();
  }
  const view = sheet({
    title: '复用到新月份',
    wide: true,
    body: <PlanEditor sourceId={id} initialMonth={month || first} close={result => view.close(result)} dismiss={dismiss} />,
    onDismiss: () => dismiss(),
    onMount(dialog) {
      dialog.classList.add('plan-sheet');
      dialog.setAttribute('aria-label', '复用到新月份');
      dialog.querySelector('form').addEventListener('submit', event => event.preventDefault());
    }
  });
}

function readTree(id, prior) {
  const rows = [];
  const previous = new Map(prior?.map(row => [row.id, row]));
  function visit(g, depth) {
    const old = previous.get(g.id);
    const members = g.memberIds.filter(uid => person(uid).active);
    const row = { id: g.id, base: g, depth, included: !prior || !depth || Boolean(old?.included), title: g.title,
      ownerId: g.ownerId, memberIds: members, target: g.kind === 'measure' ? String(g.target) : '' };
    if (old) {
      if (old.title !== old.base.title) row.title = old.title;
      if (old.ownerId !== old.base.ownerId) row.ownerId = old.ownerId;
      if (g.unit === old.base.unit && g.kind === old.base.kind && old.target !== String(old.base.target)) row.target = old.target;
      if (old.memberIds.join() !== old.base.memberIds.join()) row.memberIds = old.memberIds.filter(uid => person(uid).active);
      row.memberIds = row.memberIds.filter(uid => uid !== row.ownerId);
    }
    rows.push(row);
    for (const child of children(g.id)) visit(child, depth + 1);
  }
  visit(goal(id), 0);
  return rows;
}

function allocation(row, direct) {
  if (row.base.kind !== 'measure' || !direct?.length) return '';
  const parts = direct.filter(child => child.base.kind === 'measure' && child.base.alignMode !== 'driver' && child.base.unit === row.base.unit);
  if (!parts.length) return '';
  const assigned = parts.reduce((sum, child) => sum + Number(child.target), 0);
  const gap = Number(row.target) - assigned;
  const unit = row.base.unit;
  return '已分配 ' + num(assigned, 4) + ' ' + unit + (Math.abs(gap) < .00005 ? '，已分完' : (gap < 0 ? '，超出 ' : '，待分配 ') + num(Math.abs(gap), 4) + ' ' + unit);
}

function changed(row) {
  const g = row.base;
  return row.title !== g.title || row.ownerId !== g.ownerId || row.memberIds.join() !== g.memberIds.join() || (g.kind === 'measure' && Number(row.target) !== g.target);
}

function rowError(row) {
  if (!row.title.trim()) return '请填写目标名称';
  if (row.base.kind === 'measure' && (row.target === '' || !(Number(row.target) >= 0 && Number(row.target) <= 1e12))) return '请填写有效的非负目标值';
  if (!person(row.ownerId).active) return '负责人已停用，请换人';
  if (!row.depth && row.base.scope === 'personal' && !isAdmin() && row.ownerId !== store.me.id && !teamSet().has(row.ownerId)) return '请选择自己或团队成员负责';
  if (row.memberIds.length > 30) return '协作者最多 30 人';
  if (row.memberIds.some(id => !person(id).active)) return '请重新选择在职协作者';
  return '';
}

function PlanEditor({sourceId, initialMonth, close, dismiss}) {
  const [rows, setRows] = useState(() => readTree(sourceId));
  const [month, setMonth] = useState(initialMonth);
  const [review, setReview] = useState(false);
  const [query, setQuery] = useState('');
  const [folded, setFolded] = useState(() => new Set(rows.length > 12 ? rows.filter(r => r.depth === 1 && children(r.id).length).map(r => r.id) : []));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(store.seq);
  const [cycles, setCycles] = useState([]);
  const [readError, setReadError] = useState(false);
  const previous = useRef({});
  const list = useRef(null);
  const root = rows[0].base;
  const minMonth = shiftMonth(root.endDate.slice(0, 7), 1);
  const current = goal(sourceId);
  const available = canReuse(current);
  const existing = cycles.find(g => goal(g.id) && (g.targetMonth === month || overlapsMonth(goal(g.id), month)));
  const range = monthBounds(month);
  const selected = new Set();
  const direct = new Map();
  const visible = new Set();
  const byId = new Map(rows.map(r => [r.id, r]));
  const search = query.trim().toLowerCase();
  const included = rows.filter(row => {
    const parent = row.base.parentId;
    if (!row.included || parent && !selected.has(parent)) return false;
    selected.add(row.id);
    if (!direct.has(parent)) direct.set(parent, []);
    direct.get(parent).push(row);
    return true;
  });
  const stale = available && rows.some(row => goal(row.id)?.version !== row.base.version || goal(row.id)?.parentId !== row.base.parentId || children(row.id).some(child => !byId.has(child.id)));
  const audience = new Set(included.flatMap(r => [r.ownerId, ...r.memberIds])).size;
  const retired = included.reduce((sum, row) => sum + row.base.memberIds.filter(id => !person(id).active).length, 0);
  const validation = included.find(rowError);
  const hasOtherDates = included.some(row => row.base.startDate !== root.startDate || row.base.endDate !== root.endDate);
  const reviewError = !range || month < minMonth ? '请选择' + monthName(minMonth) + '或之后的月份。'
    : validation ? '「' + validation.base.title + '」' + rowError(validation) + '。' : '';
  const collapsed = new Set();
  for (const row of rows) {
    const parent = row.base.parentId;
    if (parent && !selected.has(parent)) continue;
    if (review) {
      if (selected.has(row.id)) visible.add(row.id);
    } else if (search) {
      if ([row.title, row.base.title, person(row.ownerId).name].join(' ').toLowerCase().includes(search)) {
        for (let match = row; match; match = byId.get(match.base.parentId)) visible.add(match.id);
      }
    } else {
      if (!collapsed.has(parent)) visible.add(row.id);
      if (collapsed.has(parent) || folded.has(row.id)) collapsed.add(row.id);
    }
  }

  useEffect(() => subscribe(kind => {
    if (kind === 'load' || (kind === 'delta' && (store.removedGoalIds.length || store.updatedEvents.some(e => e.type.startsWith('goal.') || e.type.startsWith('member.'))))) setRevision(v => v + 1);
  }), []);
  useEffect(() => {
    let live = true;
    get('/api/goals/' + encodeURIComponent(sourceId)).then(data => {
      if (live) {
        setReadError(false);
        setCycles(data.relatedCycles || []);
      }
    }).catch(() => {if (live) setReadError(true);});
    return () => { live = false; };
  }, [sourceId, revision]);

  function update(row, data) {
    setRows(old => old.map(r => r.id === row.id ? {...r, ...data} : r));
    setError('');
  }
  async function assign(row, multi) {
    const only = !multi && !row.depth && root.scope === 'personal' && !isAdmin() ? new Set([store.me.id, ...teamSet()]) : null;
    const ids = await pickPeople({title: multi ? '选择协作者' : '更换负责人', multiple: multi, only, goalId: row.id,
      exclude: multi ? [row.ownerId] : [], selected: multi ? row.memberIds.filter(id => person(id).active) : [row.ownerId]});
    if (ids) update(row, multi ? {memberIds: ids} : {ownerId: ids[0], memberIds: row.memberIds.filter(id => id !== ids[0])});
  }
  function toggle(id) {
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  }
  function stage(next) {
    setReview(next);
    setError('');
    list.current.scrollTop = 0;
    list.current.focus({preventScroll:true});
  }
  async function submit() {
    if (busy || stale || !available || reviewError || existing) return;
    if (!review) return stage(true);
    const items = included.map(({id, base, title, target, ownerId, memberIds}) => ({
      id, version: base.version, title: title.trim(), target: base.kind === 'measure' ? Number(target) : null, ownerId, memberIds
    }));
    const payload = JSON.stringify({month,items});
    if (previous.current.payload !== payload) previous.current = {payload, requestId: uid('reuse').join('')};
    setBusy(true);
    setError('');
    try {
      const result = await mutate('POST', '/api/goals/' + encodeURIComponent(sourceId) + '/reuse', {month, items, requestId: previous.current.requestId});
      if (!goal(result.id)) await reload().catch(() => {});
      close('ok');
      toast(monthName(result.month) + '计划已生成，共 ' + result.count + ' 项。');
      location.hash = (goal(result.id) ? '#/g/' + encodeURIComponent(result.id) + '/path' : '#/map') + '?month=' + result.month;
    } catch (failure) {
      setError(failure.message);
      if (failure.status === 409) setRevision(v => v + 1);
      setBusy(false);
    }
  }
  if (!available || rows.some(r => !goal(r.id))) return <p role="alert" className="plan-warning">部分目标已归档或权限已变更。请关闭窗口并重新选择。</p>;
  const adjusted = month !== initialMonth || rows.some(row => !row.included || changed(row));
  return <div className="plan-editor" aria-busy={busy} data-adjusted={adjusted}>
    <div className="plan-settings">
      <div><b>{review ? '确认新计划' : '调整拆解路径'}</b><small><span title={root.title}>来源 · {root.title}</span> <span>{root.startDate} 至 {root.endDate}</span></small></div>
      {review ? <b>{monthName(month)}</b> : <label>新月份<input type="month" min={minMonth} max="9999-12" value={month} onChange={e => {setMonth(e.target.value);setError('');}} /></label>}
    </div>
    <div className="plan-scroll" tabIndex="-1" ref={list}>
      <p className="plan-hint">{range ? range.join(' 至 ') + ' · ' : ''}所有勾选项按整月创建，进度从零开始。原目标和历史记录保留。</p>
      {hasOtherDates && <p className="plan-hint">部分下级原周期不同，已在对应目标下标明。新计划创建后可单独调整日期和上级路径。</p>}
      {readError && <p role="alert" className="plan-warning">暂时无法核对关联周期，提交时会再次校验。<button type="button" className="link" onClick={() => setRevision(v => v + 1)}>重新核对</button></p>}
      {root.alignId && <p className="plan-hint">自主目标仅挂靠双方可见的同期公司目标，找不到时留空。</p>}
      {retired > 0 && <p className="plan-warning">已略过 {retired} 处停用的协作者，请核对人员。</p>}
      {review ? <p className="plan-summary">调整了 {included.filter(changed).length} 项，略过 {rows.length - included.length} 项。确认后，相关同事即可看到新计划。</p> : rows.length > 1 && <div className="plan-tools">
        <label className="search">{icon('search')}<input type="search" placeholder="搜目标或负责人" aria-label="搜索拆解路径" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <button type="button" className="link" onClick={() => {setRows(rows.map(r => ({...r,included:true})));setQuery('');setFolded(new Set());}}>全部保留</button>
        <button type="button" className="link" onClick={() => {setRows(rows.map(r => ({...r,included:!r.depth})));setQuery('');setFolded(new Set());}}>只留主目标</button>
      </div>}
      {!visible.size && <p className="muted">没有匹配的路径，请更换关键词。</p>}
      {rows.filter(r => visible.has(r.id)).map(row => {
        const {id,base:g,depth,title,target,ownerId,memberIds} = row;
        const on = selected.has(id);
        const branch = direct.get(id);
        const gap = allocation(row, branch);
        const members = memberIds.map(id => person(id).name).join('、');
        const driver = depth > 0 && g.alignMode === 'driver';
        const issue = on && rowError(row);
        return <section key={id} data-plan-row={id} className={'plan-row' + (on ? '' : ' off')} style={{'--depth':depth}}>
          <div className="plan-line">
            {review ? <b>{title}</b> : <>
              {depth ? <input type="checkbox" checked={on} aria-label={'保留' + g.title + '及下级'} onChange={e => {
                const group = new Set([id]);
                const checked = e.target.checked;
                setRows(rows.map(r => {
                  if (group.has(r.base.parentId)) group.add(r.id);
                  return group.has(r.id) ? {...r, included:checked} : r;
                }));
              }} /> : <span className="plan-type">主目标</span>}
              <input aria-label={g.title + '的名称'} type="text" maxLength={60} disabled={!on} value={title} onChange={e => update(row,{title:e.target.value})} />
            </>}
            {g.kind === 'measure' ? <span className="plan-amount">{review ? <b>{num(Number(target),4)}</b> : <input aria-label={g.title + '的目标值'} type="number" min="0" max="1000000000000" step="any" disabled={!on} value={target} onChange={e => update(row,{target:e.target.value})} />}{g.unit}</span> : <small>做完就行</small>}
          </div>
          {on && <div className="plan-roles">
            {driver && <span>支撑指标</span>}
            {review ? <span>负责人 · {person(ownerId).name}{members && '　协作 · ' + members}</span> : <>
              <button type="button" onClick={() => assign(row,false)} aria-label={'更换' + g.title + '的负责人'}>{icon('user-round')}{person(ownerId).name}{icon('chevron-down')}</button>
              <button type="button" title={members} onClick={() => assign(row,true)} aria-label={'选择' + g.title + '的协作者'}>{icon('users')}{memberIds.length ? memberIds.length + ' 人协作' : '加协作者'}</button>
            </>}
            {gap && <span>{gap}</span>}
            {!review && !search && children(id).length > 0 && <button className="plan-fold" type="button" aria-expanded={!folded.has(id)} onClick={() => toggle(id)}>{folded.has(id) ? '展开' : '收起'} {children(id).length} 项{icon(folded.has(id) ? 'chevron-down' : 'chevron-up')}</button>}
          </div>}
          {on && (g.startDate !== root.startDate || g.endDate !== root.endDate) && <small className="plan-change">原周期 · {g.startDate} 至 {g.endDate}</small>}
          {on && changed(row) && <small className="plan-change">原计划 · {g.title} {g.kind === 'measure' && num(g.target,4) + ' ' + g.unit} · {person(g.ownerId).name}</small>}
          {issue && <small className="plan-warning">{issue}</small>}
        </section>;
      })}
    </div>
    <div className="plan-bottom">
      {stale ? <p role="alert">原计划有变化，请核对最新版本。<button type="button" className="link" onClick={() => {setRows(readTree(sourceId,rows));setFolded(new Set());setQuery('');stage(false);}}>保留调整并刷新</button></p>
      : existing ? <p role="alert">该月计划已生成。<button type="button" className="link" disabled={busy} onClick={() => dismiss(() => {
        const item = goal(existing.id);
        if (item) location.hash = '#/g/' + encodeURIComponent(item.id) + '?month=' + item.startDate.slice(0,7);
      })}>查看已有目标</button></p>
      : (error || reviewError) && <p role="alert">{error || reviewError}</p>}
      {validation && !review && <button type="button" className="link" onClick={() => {
        setQuery('');
        setFolded(new Set());
        requestAnimationFrame(() => {
          const node = Array.from(list.current?.querySelectorAll('[data-plan-row]') || []).find(node => node.dataset.planRow === validation.id);
          node?.scrollIntoView({block:'center'});
          node?.querySelector('input[type=text]')?.focus({preventScroll:true});
        });
      }}>定位待调整项</button>}
      <div className="plan-controls">
        <span aria-live="polite">已选 {included.length} / {rows.length} 项 · {audience} 人</span>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => review ? stage(false) : dismiss()}>{review ? '返回调整' : '取消'}</button>
        <button type="button" className="btn primary" disabled={busy || stale || Boolean(existing || reviewError)} onClick={submit}>{busy ? '正在创建…' : review ? '确认创建' : '预览计划'}</button>
      </div>
    </div>
  </div>;
}
