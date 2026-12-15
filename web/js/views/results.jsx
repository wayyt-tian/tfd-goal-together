import {useEffect, useRef, useState} from 'react';
import {get} from '../api.js';
import {store, canAccessReview} from '../store.js';
import {avatar, icon, num, pct, statusChip, challengeChip, toast} from '../ui.jsx';
import {resultsHash, resultsUrl} from '../results-link.js';
import {monthName, validMonth, shiftMonth} from '../period.js';
import {pickPeople} from '../pickers.jsx';
import '../../css/results.css';

const limit = 12;
const roleNames = {all:'全部',owned:'负责',joined:'协作'};
function rangeIssue(from,to) {
  if (!validMonth(from) || !validMonth(to)) return '请选择完整的起始月份和结束月份。';
  if (to < from) return '结束月份不能早于起始月份。';
  if (to > (shiftMonth(from,11) || '9999-12')) return '一次最多查看连续 12 个月，请缩短区间。';
  return '';
}

function ResultsRange({id,from,to,role,onDirty}) {
  const [start,setStart] = useState(from);
  const [end,setEnd] = useState(to);
  const issue = rangeIssue(start,end);
  const latest = store.today.slice(0,7);
  const apply = (a,b) => {
    if (rangeIssue(a,b)) return;
    setStart(a);
    setEnd(b);
    onDirty(false);
    location.hash = resultsHash(id,{from:a,to:b,role});
  };
  return <form className="results-range" noValidate onSubmit={event => {event.preventDefault();apply(start,end);}}>
    <div className="results-dates">
      <label>起始月份<input type="month" min="0001-01" max="9999-12" value={start} aria-label="起始月份" onChange={e => {
        setStart(e.target.value);
        onDirty(e.target.value !== from || end !== to);
      }} /></label>
      <label>结束月份<input type="month" min="0001-01" max="9999-12" value={end} aria-label="结束月份" onChange={e => {
        setEnd(e.target.value);
        onDirty(e.target.value !== to || start !== from);
      }} /></label>
      <button className="btn soft" type="submit" disabled={Boolean(issue)}>查看区间</button>
    </div>
    <div className="results-presets">
      {[[shiftMonth(latest,-2),'近 3 个月'],[shiftMonth(latest,-5),'近 6 个月'],[latest.slice(0,4) + '-01','今年至今']].map(([value,label]) =>
        <button type="button" key={label} className="link" disabled={!value} aria-pressed={start === value && end === latest} onClick={() => apply(value,latest)}>{label}</button>)}
    </div>
    {issue && <p className="results-error" role="alert">{issue}</p>}
    {!issue && (start !== from || end !== to) && <p className="muted" role="status">点击「查看区间」更新数据和分享链接。</p>}
  </form>;
}

function Share({url,disabled}) {
  const [fallback,setFallback] = useState(false);
  const box = useRef(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setFallback(false);
      toast('链接已复制，仅有查看权限的同事可打开。');
    } catch {
      setFallback(true);
      requestAnimationFrame(() => {box.current?.focus();box.current?.select();});
    }
  };
  return <div className="results-share">
    <button className="btn primary" type="button" onClick={copy} disabled={disabled}>{icon('link-2')}复制分享链接</button>
    <small>{icon('lock')}链接不会授予查看权限</small>
    {fallback && !disabled && <label role="status">请手动复制链接<input ref={box} aria-label="分享链接" readOnly value={url} onFocus={event => event.target.select()} /></label>}
  </div>;
}

function dueFacts(goals,today,month) {
  const due = goals.filter(g => g.role === 'owner' && g.endDate <= today && (!month || g.endDate.startsWith(month)));
  return {total:due.length,done:due.filter(g => g.status === 'done').length};
}

function Overview({data}) {
  const {summary:s,goals,months,today,person} = data;
  const due = dueFacts(goals.filter(g => g.endDate.slice(0,7) <= data.to),today);
  const [all,setAll] = useState(false);
  const rows = [...months].reverse();
  const show = all ? rows : rows.slice(0,3);
  return <>
    <section className="card results-overview" aria-label="区间概况">
      <div><span>负责目标</span><b>{s.ownedCount}<small> 项</small></b><small>已达成 {s.doneCount} 项</small></div>
      <div data-result-due=""><span>到期目标达成</span><b>{due.total ? due.done + ' / ' + due.total : '—'}</b><small>{due.total ? '只计区间内到期的负责项' : '暂无到期的负责目标'}</small></div>
      <div><span>协作目标</span><b>{s.collabCount}<small> 项</small></b><small>本人参与，其他人负责</small></div>
      <div><span>本人进展</span><b>{s.checkinCount}<small> 笔</small></b><small>已确认贡献 {s.recognizedCount} 笔</small></div>
    </section>
    <section className="results-monthly" aria-label="逐月复盘">
      <div className="results-section-head"><h2>逐月复盘</h2><small>点击月份查看当月目标、自评和上级反馈</small></div>
      <div className="card">
        <div className="results-month-row labels" aria-hidden="true"><span>自然月</span><span>到期目标达成</span><span>本人进展</span><span>确认贡献</span><span>当月复盘</span></div>
        {show.map(m => {
          const stats = dueFacts(goals,today,m.month);
          const future = m.month > today.slice(0,7);
          const review = m.review;
          const reviewState = review?.calibratedAt ? '已有反馈' : review?.selfSubmittedAt ? '已自评' : future ? '未开始' : '查看快照';
          return <a key={m.month} data-results-month={m.month} className="results-month-row" href={'#/p/' + person.id + '/review?month=' + m.month}>
            <b>{monthName(m.month)}</b>
            <span><small>到期达成 </small>{stats.total ? stats.done + ' / ' + stats.total : future ? '未开始' : '暂无到期项'}
              {stats.total > 0 && <i className="results-track"><i style={{width:pct(stats.done/stats.total)}} /></i>}</span>
            <span><small>本人进展 </small>{future ? '—' : m.checkinCount + ' 笔'}</span>
            <span><small>确认贡献 </small>{future ? '—' : m.recognizedCount + ' 笔'}</span>
            <span>{reviewState}{icon('chevron-right')}</span>
          </a>;
        })}
        {rows.length > 3 && <button type="button" aria-expanded={all} className="link results-expand" onClick={() => setAll(!all)}>
          {all ? '收起较早月份' : '再看前 ' + (rows.length - 3) + ' 个月'}{icon(all ? 'chevron-up' : 'chevron-down')}
        </button>}
      </div>
    </section>
  </>;
}

function net(value,records,unit) {
  if (!records) return '暂无记录';
  if (value == null) return records + ' 笔进展';
  return (value > 0 ? '+' : '') + num(value,4) + ' ' + unit;
}
function mine(fact,unit) {
  if (!fact.myRecords) return '暂无记录';
  if (!fact.myValueRecords || fact.myValue == null) return fact.myRecords + ' 笔进展';
  return net(fact.myValue,fact.myValueRecords,unit);
}
function achievement(g) {
  if (g.kind === 'action') return g.status === 'done' ? '已完成' : '行动项';
  return num(g.value,4) + ' / ' + num(g.target,4) + ' ' + g.unit;
}

function ResultGoal({g,today}) {
  const future = g.startDate > today;
  const measured = g.kind === 'measure';
  const missed = g.endDate < today && g.status !== 'done' && (!measured || g.target > 0);
  const latest = g.monthlyFacts.filter(item => item.month <= today.slice(0,7)).at(-1) || g.monthlyFacts[0];
  const href = '#/g/' + encodeURIComponent(g.id);
  const [open, setOpen] = useState(false);
  return <article data-result-goal={g.id} className="result-goal">
    <div className="result-columns">
      <div>
        <a className="result-title" href={href + '?month=' + latest.month}>{g.title}{icon('arrow-up-right')}</a>
        <small>{g.role === 'owner' ? '负责' : '协作'} · {g.startDate} 至 {g.endDate}</small>
      </div>
      <div><small>全周期实绩 / 目标</small><b>{achievement(g)}</b>
        <div className="result-completion"><strong>{future ? '—' : pct(g.completion,1)}</strong>{missed
          ? <span className="chip tone-quiet sm">到期未达成</span> : statusChip(g,{small:true})}</div>
      </div>
      <div><small>区间净增</small><b>{future ? '未开始' : net(g.rangeValue,g.rangeRecords,g.unit)}</b></div>
      <div><small>本人填报</small><b>{future ? '未开始' : mine(g,g.unit)}</b>
        {g.myRecords > 0 && <small>{g.myRecords} 笔 · 确认 {g.recognizedCount} 笔</small>}
      </div>
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={(open ? '收起' : '展开') + g.title + '的逐月明细'}>
        {open ? '收起' : '明细'}{icon(open ? 'chevron-up' : 'chevron-down')}
      </button>
    </div>
    {open && <div className="result-detail">
      <div className="result-meta">
        <span>{g.scope === 'company' ? '公司目标' : '自主目标'} · 负责人 {g.ownerName}</span>
        {challengeChip(g,{showCommitted:true})}
        {measured && g.alignMode === 'driver' && <span>支撑指标</span>}
        <a href={href + '/feed?month=' + latest.month}>核对进展记录{icon('arrow-up-right')}</a>
      </div>
      {g.guardrail && <p>护栏要求　{g.guardrail}</p>}
      <div className="result-facts">
        {g.monthlyFacts.map(f => {
          const upcoming = future || f.month > today.slice(0,7);
          return <a key={f.month} href={href + '/path?month=' + f.month}>
            <b>{monthName(f.month)}{icon('arrow-up-right')}</b>
            {upcoming ? <span>未开始</span> : <>
              <span>{measured ? '目标净增' : '目标进展'}　{net(f.value,f.records,g.unit)}</span>
              <span>本人填报　{mine(f,g.unit)}</span>
              <small>本人 {f.myRecords} 笔 · 确认 {f.recognizedCount} 笔</small>
            </>}
          </a>;
        })}
      </div>
      {g.outsideRange?.records > 0 && <p>所选月份之外另有 {net(g.outsideRange.value,g.outsideRange.records,g.unit)}，计入全周期。</p>}
      {g.outsidePeriod?.records > 0 && <p>目标起止日之外另有 {net(g.outsidePeriod.value,g.outsidePeriod.records,g.unit)}，计入全周期。</p>}
    </div>}
  </article>;
}

function GoalList({data,role,dirty}) {
  const [query,setQuery] = useState('');
  const [shown,setShown] = useState(limit);
  const self = data.person.id === store.me.id;
  const match = {owned:'owner',joined:'collaborator'};
  const goals = data.goals.filter(g => role === 'all' || g.role === match[role]);
  const list = goals.filter(g => (g.title + ' ' + g.ownerName).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="results-goals" aria-label="目标与完成度">
    <div className="results-section-head">
      <h2>目标与完成度 <small>{list.length} 项</small></h2>
      <div className="results-filters" role="group" aria-label="按分工筛选目标">
        {Object.entries(roleNames).map(([key,label]) => <button key={key} data-results-role={key} type="button"
          className={'chip-btn' + (role === key ? ' on' : '')} aria-pressed={role === key} disabled={dirty}
          onClick={() => {location.hash = resultsHash(data.person.id,{from:data.from,to:data.to,role:key});}}>
          {key === 'all' ? label : (self ? '我' : 'TA') + label + '的'}
        </button>)}
      </div>
      {data.goals.length > limit && <label className="search">{icon('search')}<input type="search" aria-label="搜索目标或负责人" placeholder="搜目标或负责人" value={query} onChange={e => {setQuery(e.target.value);setShown(limit);}} /></label>}
    </div>
    <p className="results-note">每个目标只列一次。完成度按最新全周期实绩计算，区间净增按业务日期统计。本人填报只计本人在该项直接记录的进展。</p>
    {list.length ? <div className="card">
      <div className="result-columns labels" aria-hidden="true"><span>目标与分工</span><span>全周期实绩 / 目标</span><span>区间净增</span><span>本人填报</span><span /></div>
      {list.slice(0,shown).map(g => <ResultGoal key={g.id} g={g} today={data.today} />)}
      {list.length > shown && <button className="link results-expand" type="button" onClick={() => setShown(shown + limit)}>再显示 {Math.min(limit,list.length-shown)} 项{icon('chevron-down')}</button>}
    </div> : <div className="soft-empty">{icon('target')}{query ? '没有匹配的目标，请调整搜索词。' : goals.length || data.goals.length ? '该区间没有这类目标，可以切换分工。' : '这个区间暂时没有关联目标，可以调整月份范围。'}</div>}
  </section>;
}

function Denied() {
  return <div className="soft-empty" role="alert">{icon('lock')}无法查看跨周期成果，请确认登录账号及当前管理范围。<a className="btn ghost sm" href="#/">回到我的</a></div>;
}

function Results({id,from,to,role,revision}) {
  const [refresh,setRefresh] = useState(0);
  const [state,setState] = useState({});
  const [dirty,setDirty] = useState(false);
  const issue = rangeIssue(from,to);
  const allowed = canAccessReview(id) && store.people.has(id);
  useEffect(() => {
    if (!allowed || issue) return;
    let current = true;
    const load = () => get('/api/people/' + id + '/results?' + new URLSearchParams({from,to}))
      .then(data => { if (current) setState({data}); })
      .catch(error => { if (current) setState({error}); });
    const handle = setTimeout(load,120);
    return () => {current = false;clearTimeout(handle);};
  },[id,from,to,revision,refresh,allowed,issue]);
  useEffect(() => {
    const recheck = () => { if (document.visibilityState === 'visible') setRefresh(value => value+1); };
    document.addEventListener('visibilitychange',recheck);
    return () => document.removeEventListener('visibilitychange',recheck);
  },[]);
  const {data,error} = state;
  const url = resultsUrl(id,{from,to,role});
  if (!allowed || [401,403,404].includes(error?.status)) return <Denied />;
  if (issue || !Object.hasOwn(roleNames,role)) return <div className="soft-empty" role="alert">{issue || '分工筛选无效。'}
    <a className="btn soft sm" href={resultsHash(id,{from:shiftMonth(store.month,-2) || '0001-01',to:store.month})}>重置区间</a></div>;
  if (error) return <div className="soft-empty" role="alert">{error.message}<button className="btn ghost sm" onClick={() => {setState({});setRefresh(value => value+1);}}>重试</button></div>;
  if (!data) return <div className="loading" role="status">{icon('orbit')}正在整理跨周期成果…</div>;
  const p = data.person;
  const ids = new Set([...store.people.keys()].filter(uid => canAccessReview(uid) && store.people.get(uid).active));
  async function switchPerson() {
    const picked = await pickPeople({title:'切换成员',hint:'仅列出你有权查看成果的在职成员，切换后保留月份区间与分工筛选。',selected:[id],only:ids});
    if (picked && canAccessReview(picked[0])) location.hash = resultsHash(picked[0],{from,to,role});
  }
  return <>
    <header className="results-header">
      <a className="results-profile" href={'#/p/' + id + '?month=' + to} title="查看个人主页">{avatar(id,'xl')}</a>
      <div>
        <h1>{p.name} · 跨周期成果</h1>
        <p>{[p.dept,p.title].filter(Boolean).join(' · ')}{ids.size > 1 && <button type="button" className="link" disabled={dirty} onClick={switchPerson}>切换成员{icon('chevron-down')}</button>}</p>
      </div>
      <Share key={url} url={url} disabled={dirty} />
    </header>
    <ResultsRange id={id} from={from} to={to} role={role} onDirty={setDirty} />
    <p className="results-note">{icon('lock')}仅本人及有权限的管理者可见。按当前分工汇总，数据截至 {data.today}。</p>
    <Overview data={data} />
    <GoalList key={role} data={data} role={role} dirty={dirty} />
  </>;
}

export default {
  title: () => '跨周期成果',
  render({id,query}) {
    const to = query.to ?? store.month;
    const from = query.from ?? (shiftMonth(to,-2) || '0001-01');
    return <div className="page person-results"><Results key={[store.me.id,id,from,to].join(':')} id={id}
      from={from} to={to} role={query.role ?? 'all'} revision={store.seq} /></div>;
  }
};
