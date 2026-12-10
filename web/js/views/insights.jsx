import { Ui, joinNodes } from "../react-runtime.jsx";
// 风险与待办速览：遵循“无一分可减”原则，剔除寒暄与解释性套话，仅以单行结构化条目披露需介入的风险与缺口。
import { store, person, children, isAdmin, isLead, teamSet, periodGoals, goalMatchesMonth } from "../store.js";
import { esc, icon, num, pct } from "../ui.jsx";

function scopeGoals() {
  const all = periodGoals();
  if (isAdmin()) return all;
  if (isLead()) {
    const team = teamSet();
    const ids = new Set([store.me.id, ...team]);
    return all.filter(g => ids.has(g.ownerId) || g.memberIds.some(id => ids.has(id)));
  }
  return all.filter(g => g.ownerId === store.me.id || g.memberIds.includes(store.me.id));
}

const names = (ids, max = 2) => {
  const list = [...new Set(ids)].map(id => esc(person(id).name));
  return list.length > max ? `${list.slice(0, max).join('、')} 等 ${list.length} 人` : list.join('、');
};

export function insights({ limit = 4 } = {}) {
  const list = scopeGoals();
  const active = list.filter(g => g.stat && !['done', 'upcoming'].includes(g.stat.status));
  const leaves = active.filter(g => !g.stat.childCount);
  const out = [];

  // 1. 阻碍求援（最高优）
  const help = active.filter(g => g.stat.signal === 'help' || g.stat.blocked);
  if (help.length) {
    const first = help.find(g => g.stat.blocker) || help[0];
    out.push({
      tone: 'help',
      badge: `阻碍 ${help.length}`,
      title: esc(first.title),
      meta: esc(first.stat.blocker || person(first.ownerId).name) + (help.length > 1 ? ` · 等 ${help.length} 项` : ''),
      href: help.length === 1 ? '#/g/' + encodeURIComponent(first.id) : '#/pulse?filter=help'
    });
  }

  // 2. 进度明显落后
  const behind = active.filter(g => g.stat.deviation !== null && g.stat.status === 'risk').sort((a, b) => a.stat.deviation - b.stat.deviation);
  if (behind.length) {
    const g = behind.find(x => x.stat.childCount) || behind[0];
    const worstKid = children(g.id).filter(c => goalMatchesMonth(c) && c.stat && c.stat.deviation !== null && c.stat.status !== 'ok').sort((a, b) => a.stat.deviation - b.stat.deviation)[0];
    out.push({
      tone: 'risk',
      badge: `落后 ${behind.length}`,
      title: esc(g.title),
      meta: `慢 ${Math.round(-g.stat.deviation * 100)}%` + (worstKid ? ` · 卡在 ${esc(worstKid.title)}` : ` · ${esc(person(g.ownerId).name)}`),
      href: '#/g/' + encodeURIComponent(g.id)
    });
  }

  // 3. 尚未拆完的目标份额
  const gap = active.filter(g => g.kind === 'measure' && g.stat.childCount && g.stat.gap > 1e-6 && (g.ownerId === store.me.id || isAdmin())).sort((a, b) => b.stat.gap / (b.target || 1) - a.stat.gap / (a.target || 1));
  if (gap.length) {
    out.push({
      tone: 'watch',
      badge: '待拆解',
      title: esc(gap[0].title),
      meta: `余 ${num(gap[0].stat.gap)} ${esc(gap[0].unit)}`,
      href: '#/g/' + encodeURIComponent(gap[0].id)
    });
  }

  // 4. 超期停更盲区
  const stale = leaves.filter(g => g.stat.stale);
  if (stale.length) {
    out.push({
      tone: 'quiet',
      badge: `超期 ${stale.length}`,
      title: names(stale.map(g => g.ownerId), 2),
      meta: `${store.settings.staleDays} 天未更`,
      href: isLead() ? '#/team?filter=stale' : '#/'
    });
  }

  // 5. 仅在异常较少时补充 1 条高突破进展，避免稀释风险注意力
  if (out.length < 2) {
    const stretchGood = list.filter(g => g.challengeLevel === 'stretch' && (g.stat?.completion ?? 0) >= 0.7).sort((a, b) => (b.stat.completion || 0) - (a.stat.completion || 0));
    if (stretchGood.length) {
      out.push({
        tone: 'ok',
        badge: '突破',
        title: esc(stretchGood[0].title),
        meta: `${pct(stretchGood[0].stat.completion)} · ${esc(person(stretchGood[0].ownerId).name)}`,
        href: '#/g/' + encodeURIComponent(stretchGood[0].id)
      });
    }
  }

  return out.slice(0, limit);
}

export function assistantCard({ limit = 4, compact = false } = {}) {
  const list = scopeGoals();
  const items = insights({ limit });
  const roots = periodGoals().filter(g => !g.parentId && g.scope === 'company' && g.stat && g.stat.status !== 'upcoming');
  const tp = roots.length ? Math.max(...roots.map(r => r.stat.timeProgress || 0)) : null;

  return <Ui as="section" className={`assistant clean minimal${compact ? ' compact' : ''}`} data-key={"assistant"} key={"assistant"}>
    <Ui as="div" className={"assistant-body"}>
      <Ui as="header" className={"insight-head"}>
        <Ui as="h2">{icon('compass')}{"重点关注"}</Ui>
        {tp !== null ? <Ui as="span" className={"insight-pace"}>{"时间进度 "}{pct(tp)}</Ui> : null}
      </Ui>
      {items.length ? <Ui as="div" className={"insight-list"}>
        {joinNodes(items.map((item, i) => <Ui as="a" href={item.href} className={"insight-row"} data-key={`in-${i}-${item.tone}`} key={`in-${i}-${item.tone}`}>
          <Ui as="span" className={`chip tone-${item.tone} sm`}>{item.badge}</Ui>
          <Ui as="span" className={"insight-main"}>
            <Ui as="b">{item.title}</Ui>
            {item.meta ? <Ui as="small">{item.meta}</Ui> : null}
          </Ui>
          {icon('chevron-right', 'chev')}
        </Ui>), '')}
      </Ui> : <Ui as="p" className={"insight-calm"}>{icon('sun')}<Ui as="span">{list.length ? '所选月份节奏平稳，暂无异常待办' : '所选月份暂无相关目标'}</Ui></Ui>}
    </Ui>
  </Ui>;
}
