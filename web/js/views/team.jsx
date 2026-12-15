import { setPageQuery } from '../page-state.js';
import { Ui } from '../react-runtime.jsx';
import { store, isAdmin, departmentName } from '../store.js';
import { icon, avatar, emptyState, STATUS } from '../ui.jsx';
import { teamSummaries, worstChip, statusDots, lastText, byAttention } from './cards.jsx';
import '../../css/team-followup.css';

const PAGE = 12;
const FILTERS = [
  ['all', '全部', () => true],
  ['care', '需要关注', s => ['help', 'risk', 'watch', 'stale'].includes(s.worst)],
  ['none', '暂无目标', s => s.worst === 'none'],
  ['ok', '都顺利', s => ['ok', 'done'].includes(s.worst), 'ok'],
  ['risk', '有落后', s => s.risk > 0, 'risk'],
  ['help', '需要支持', s => s.help > 0, 'help'],
  ['stale', '很久没更新', s => s.stale > 0, 'quiet']
];
const matches = Object.fromEntries(FILTERS.map(([key, , test]) => [key, test]));
const priority = ['help', 'risk', 'stale', 'watch', 'neutral', 'upcoming', 'ok', 'done', 'none'];
const state = { filter: 'all', dept: '', direct: false, q: '', shown: new Map() };

function organize(rows) {
  const departments = new Map(store.departments.map(d => [d.id, d]));
  const options = new Map();
  for (const row of rows) {
    const path = [];
    for (let d = departments.get(row.p.departmentId); d; d = departments.get(d.parentId)) path.unshift(d);
    if (!path.length) path.push({ id: 'none', name: departmentName(row.p.departmentId) });
    row.path = path;
    row.label = path.map(d => d.name).join(' / ');
    path.forEach(({ id }, index) => {
      const key = String(id);
      if (!options.has(key)) options.set(key, { key, name: path.slice(0, index + 1).map(d => d.name).join(' / ') });
      if (index < path.length - 1) options.get(key).nested = true;
    });
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function followup({ p, s }) {
  if (!s.linked.length) return <Ui as="button" type="button" className="btn soft sm team-add" data-act="new-goal"
    data-scope="personal" data-owner={p.id} aria-label={`为${p.name}发起目标`}>{icon('plus')}发起目标</Ui>;
  const status = ['risk', 'stale'].includes(state.filter) ? state.filter : s.worst;
  const goal = [...s.linked].sort(byAttention).find(g => {
    if (status === 'help') return g.stat?.status !== 'done' && (g.stat?.signal === 'help' || g.stat?.blocked);
    if (status === 'stale') return g.stat?.stale && g.ownerId === p.id;
    return g.stat?.status === status;
  }) || s.linked[0];
  const reason = status === 'help' ? goal.stat.blocker || '需要支持' : status === 'stale' ? '很久没更新' : STATUS[goal.stat?.status]?.label;
  const role = goal.ownerId === p.id ? '负责' : '协作';
  return <a className="team-followup" href={`#/g/${encodeURIComponent(goal.id)}?month=${store.month}`}
    title={`${p.name}${role} · ${goal.title} · ${reason}`}>
    <span><b>{goal.title}</b><small>{role} · {reason}</small></span>
    {icon('arrow-up-right')}
  </a>;
}

function memberRow(row, grouped) {
  const { p, s, label } = row;
  const job = [p.title || '成员', grouped && row.path.slice(1).map(d => d.name).join(' / ')].filter(Boolean).join(' · ');
  return <div className="team-member" key={p.id}>
    <a className="team-row" href={`#/p/${p.id}?month=${store.month}`} data-key={`tr-${p.id}`}>
      {avatar(p.id, 'md')}
      <span className="tr-name"><b>{p.name}</b><small title={`${p.title} · ${label}`}>{job}</small></span>
      <span className="tr-goals">
        {s.linked.length > 0 && statusDots(s.linked)}
        <small>{[s.owned.length && `负责 ${s.owned.length}`, s.joined.length && `参与 ${s.joined.length}`].filter(Boolean).join(' · ')}</small>
      </span>
      <span className="tr-state">{worstChip(s)}{s.linked.length > 0 && <small className="muted">{lastText(s.last, s)}</small>}</span>
      {icon('chevron-right', 'chev')}
    </a>
    {followup(row)}
  </div>;
}

function departmentList(rows) {
  const grouped = rows.length > 20;
  const groups = new Map();
  for (const row of rows) {
    const key = String((grouped ? row.path[0] : row.path.at(-1)).id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const ordered = [...groups].sort(([, a], [, b]) => a[0].label.localeCompare(b[0].label, 'zh-CN'));
  const weight = list => list.reduce((n, { s }) => n + (s.help || s.risk ? 10 : 0) + Number(matches.care(s)), 0);
  const defaults = new Set([...ordered].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, 2).map(([id]) => id));
  const filtered = state.q || state.direct || state.dept || state.filter !== 'all';
  return ordered.map(([key, list]) => {
    list.sort((a, b) => priority.indexOf(a.s.worst) - priority.indexOf(b.s.worst) || a.p.name.localeCompare(b.p.name, 'zh-CN'));
    const name = grouped ? list[0].path[0].name : list[0].label;
    const care = list.filter(({ s }) => matches.care(s)).length;
    const help = list.filter(({ s }) => matches.help(s)).length;
    const risk = list.filter(({ s }) => matches.risk(s)).length;
    const missing = list.filter(({ s }) => matches.none(s)).length;
    const limit = state.shown.get(key) || PAGE;
    const open = Boolean(filtered || !grouped || defaults.has(key));
    return <Ui as="details" className="dept" data-key={`dept-${key}`} key={`${key}-${state.filter}-${state.dept}-${state.direct}-${Boolean(state.q)}-${store.month}`} data-dept={key} open={open}>
      <summary>
        <span className="dept-name" title={name}>{name}</span><small>{list.length} 人</small>
        {care > 0 && <span className="chip tone-watch sm">{care} 人需要关注</span>}
        {help > 0 && <span className="chip tone-help sm extra">{help} 人需要支持</span>}
        {risk > 0 && <span className="chip tone-risk sm extra">{risk} 人有落后</span>}
        {missing > 0 && <span className="chip tone-quiet sm">{missing} 人暂无目标</span>}
        {list.every(({ s }) => matches.ok(s)) && <span className="chip tone-ok sm">{icon('sun')}都顺利</span>}
        <span className="grow" />{icon('chevron-down', 'caret')}
      </summary>
      <div className="person-list">{list.slice(0, limit).map(row => memberRow(row, grouped))}</div>
      {list.length > limit && <Ui as="button" type="button" className="btn ghost more-btn" data-act="team-more" data-dept={key}>
        {icon('chevron-down')}再显示 {Math.min(PAGE, list.length - limit)} 位
      </Ui>}
    </Ui>;
  });
}

export default {
  title: () => '团队',
  enter({ query = {} }) {
    state.shown.clear();
    state.filter = Object.hasOwn(matches, query.filter) ? query.filter : 'all';
    state.dept = query.dept || '';
    state.direct = query.direct === '1';
    state.q = query.q || '';
  },
  render() {
    const rows = teamSummaries();
    if (!rows.length) return <div className="page team">{emptyState({
      image: 'ip-think',
      title: '你还没有团队成员',
      text: '请联系管理员，在设置中为同事指定直属上级，或设置部门负责人。'
    })}</div>;
    const departments = organize(rows);
    const directIds = new Set(store.access.directReportIds);
    const q = state.q.trim().toLocaleLowerCase();
    const scope = rows.filter(({ p, path, label }) =>
      (!state.dept || path.some(d => String(d.id) === state.dept)) &&
      (!q || `${p.name} ${p.title} ${label}`.toLocaleLowerCase().includes(q)));
    const direct = scope.filter(({ p }) => directIds.has(p.id));
    const members = state.direct ? direct : scope;
    const shown = members.filter(({ s }) => matches[state.filter](s));
    const total = new Set(shown.flatMap(({ s }) => s.linked.map(g => g.id))).size;
    const filtered = state.q || state.dept || state.direct || state.filter !== 'all';
    const filterButton = ([key, label, test, tone]) => {
      const count = members.filter(({ s }) => test(s)).length;
      const active = state.filter === key;
      return <Ui as="button" type="button" key={key} aria-pressed={active} data-act="team-filter" data-filter={key}
        className={tone ? `stat-tile tone-${tone}` : `chip-btn${active ? ' on' : ''}`}>
        {tone ? <><b>{count}</b><span>人{label}</span>{icon(active ? 'check' : 'chevron-right')}</> : <>{label}<small>{count}</small></>}
      </Ui>;
    };
    return <div className="page team">
      <header className="page-head">
        <div>
          <h1>{isAdmin() ? '全公司成员' : '我的团队'}</h1>
          <p className="lead" role="status">{filtered ? '筛选出 ' : ''}{shown.length} 位同事，所选月份关联 {total} 个目标。{state.filter !== 'all' && `状态统计覆盖筛选范围内的 ${members.length} 人。`}</p>
        </div>
        <div className="toolbar team-scope">
          <Ui as="select" aria-label="按部门筛选（含下级）" data-change="team-dept" value={state.dept}>
            <option value="">全部部门</option>
            {state.dept && !departments.some(d => d.key === state.dept) && <option value={state.dept}>该部门暂无可见成员</option>}
            {departments.map(d => <option key={d.key} value={d.key}>{d.name}{d.nested ? '（含下级）' : ''}</option>)}
          </Ui>
          <Ui as="button" type="button" className={`chip-btn${state.direct ? ' on' : ''}`} data-act="team-direct" aria-pressed={state.direct}>
            {icon(state.direct ? 'check' : 'users')}仅看直属<small>{direct.length}</small>
          </Ui>
          <label className="search">{icon('search')}
            <Ui as="input" type="search" data-keep="team-q" data-input="team-search" placeholder="搜姓名、职位或部门" value={state.q} aria-label="搜索成员" />
          </label>
        </div>
      </header>
      <div className="team-stats" role="group" aria-label="按成员目标状态筛选">{FILTERS.filter(f => f[3]).map(filterButton)}</div>
      <div className="team-filter-bar">
        <div className="chips" role="group" aria-label="按目标覆盖情况筛选">{FILTERS.filter(f => !f[3]).map(filterButton)}</div>
        {filtered && <Ui as="button" type="button" className="link" data-act="team-reset">{icon('rotate-ccw')}清空筛选</Ui>}
      </div>
      {shown.length ? departmentList(shown) : members.length && state.filter === 'none'
        ? <div className="soft-empty ok">{icon('circle-check')}所选范围内的同事都有负责或参与的目标。</div>
        : <div className="soft-empty">{icon('search')}没有符合条件的同事，可以调整部门或清空筛选。</div>}
    </div>;
  },
  actions: {
    'team-filter': el => setPageQuery({ filter: state.filter === el.dataset.filter || el.dataset.filter === 'all' ? null : el.dataset.filter }),
    'team-dept': el => setPageQuery({ dept: el.value }),
    'team-direct': () => setPageQuery({ direct: state.direct ? null : 1 }),
    'team-reset': () => {
      state.q = '';
      state.shown.clear();
      setPageQuery({ filter: null, dept: null, direct: null, q: null });
    },
    'team-search': (el, e, ctx) => {
      state.q = el.value;
      state.shown.clear();
      setPageQuery({ q: state.q }, true);
      ctx.refresh();
    },
    'team-more': (el, e, ctx) => {
      const key = el.dataset.dept;
      state.shown.set(key, (state.shown.get(key) || PAGE) + PAGE);
      ctx.refresh();
    }
  }
};
