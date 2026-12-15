import { Ui } from './react-runtime.jsx';
import { store } from './store.js';
import { shiftMonth, spansMonths, overlapsMonth } from './period.js';
import { icon } from './ui.jsx';

export function monthFilter({ detail = false } = {}) {
  const isCurrent = store.month === store.today.slice(0, 7);
  return <Ui as="section" className="month-filter" aria-label="目标周期筛选">
    <Ui as="div" className="month-controls">
      <Ui as="label" className="month-label" htmlFor="goal-month">{icon('calendar')}目标月份</Ui>
      <Ui as="div" className="month-picker">
        <Ui as="button" type="button" className="btn ghost icon-only" data-act="month-shift" data-offset="-1" aria-label="上个月" disabled={!shiftMonth(store.month, -1)}>{icon('chevron-left')}</Ui>
        <Ui as="input" id="goal-month" type="month" min="0001-01" max="9999-12" value={store.month} data-change="month-select" aria-label="目标月份" />
        <Ui as="button" type="button" className="btn ghost icon-only" data-act="month-shift" data-offset="1" aria-label="下个月" disabled={!shiftMonth(store.month, 1)}>{icon('chevron-right')}</Ui>
      </Ui>
      <Ui as="button" type="button" className="btn soft sm" data-act="month-current" disabled={isCurrent}>回到当月</Ui>
    </Ui>
    {detail ? <Ui as="p" className="month-hint">{spansMonths(detail) && overlapsMonth(detail, store.month) ? '周期内切月可留在本页，超出周期返回地图' : '切换月份将返回目标地图'}</Ui> : !isCurrent ? <Ui as="p" className="month-hint">当前按所选月份周期筛选</Ui> : null}
  </Ui>;
}
