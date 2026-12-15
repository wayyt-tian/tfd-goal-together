import {goal, store} from './store.js';
import {icon, num, pct} from './ui.jsx';
import {monthName, spansMonths} from './period.js';
import {Ui} from './react-runtime.jsx';

function factText(fact, unit) {
  if (!fact.records) return '暂无记录';
  if (fact.value == null) return fact.records + ' 笔进展';
  return (fact.value > 0 ? '+' : '') + num(fact.value, 4) + ' ' + unit + ' · ' + fact.records + ' 笔';
}

export function CycleFacts({current, detail, failed, tab}) {
  const parts = detail?.monthlyFacts || [];
  const outside = detail?.outsidePeriod;
  const related = (detail?.relatedCycles || []).map(item => goal(item.id)).filter(g => g && !g.parentId);
  const selected = parts.find(item => item.month === store.month);
  const measured = current.kind === 'measure';
  if (failed) return <div role="alert" className="cycle-info">周期和成员数据未能载入。<Ui as="button" type="button" className="link" data-act="retry-detail">重试</Ui></div>;
  if (!detail) return spansMonths(current) ? <p className="cycle-info" role="status">正在整理分月进展…</p> : null;
  return <>
    {(parts.length > 1 || outside?.records > 0) && <details className="cycle-info" data-month-facts="">
      <summary>{icon('calendar-days')}<strong>{selected ? monthName(store.month) + (measured ? '净增' : '进展') : '分月进展'}</strong>
        {selected && <b>{factText(selected,current.unit)}</b>}
        <span>{detail.monthlyFactsPartial ? '仅可见路径' : '上方为全周期累计'}</span>
        <span className="cycle-expand">查看各月{icon('chevron-down')}</span>
      </summary>
      <p>{measured ? '按实际发生日期统计计入总额的数字，已扣除冲减，撤回不计。' : '统计数字与状态进展，不含纯留言和单独的完成标记。'}{detail.monthlyFactsPartial && '仅列你有权查看的路径明细，可能与上方总额不同。'}</p>
      <div className="cycle-months">{parts.map(f => <a key={f.month} href={'#/g/' + encodeURIComponent(current.id) + '/' + tab + '?month=' + f.month}
        aria-current={f.month === store.month ? 'date' : undefined}><span>{monthName(f.month)}</span>
        <b>{f.month > store.today.slice(0,7) ? '未开始' : factText(f, current.unit)}</b></a>)}</div>
      {outside?.records > 0 && <p>另有周期外进展 {factText(outside,current.unit)}，已保留在全周期统计中。</p>}
    </details>}
    {related.length > 0 && <details className="cycle-info" data-related-cycles="">
      <summary>{icon('history')}<strong>关联周期</strong><span>另有 {related.length} 期 · 各期独立累计</span><span className="cycle-expand">查看对比{icon('chevron-down')}</span></summary>
      {[current,...related].map(g => <a className="cycle-comparison" key={g.id}
        aria-current={g === current ? 'page' : undefined} href={'#/g/' + encodeURIComponent(g.id) + '/path?month=' + g.startDate.slice(0,7)}>
        <span>{g.startDate} 至 {g.endDate}{g === current && ' · 当前'}</span><b>{g.title}</b>
        <span>{g.kind === 'measure' && num(g.stat.value,4) + ' / ' + num(g.target,4) + ' ' + g.unit + ' · '}{pct(g.stat.completion)}</span>{icon('chevron-right')}
      </a>)}
    </details>}
  </>;
}
