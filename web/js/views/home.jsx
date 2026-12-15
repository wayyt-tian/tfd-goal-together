import { Ui, joinNodes } from "../react-runtime.jsx";
// “我的”：纯粹围绕“关联目标完成进展、节奏风险与实质协同卡点”布局；异步互动消息折叠至右上角全局消息中心。
import { store, goal as getGoal, rootOf, isLead, isAdmin, teamSet, person, periodGoals, goalMatchesMonth, canAccessReview } from "../store.js";
import { esc, icon, greeting, avatar, emptyState, plainUnit, pct } from "../ui.jsx";
import { goalCard, byAttention, section, teamSummaries, worstChip } from "./cards.jsx";
import { awaySummary } from "./feed.jsx";

import { resultsHash } from '../results-link.js';
import { shiftMonth } from '../period.js';

const expanded = new Set();
const MAX = 6;
const isPersonalRoot = g => g.scope === 'personal' && !g.parentId;

function lists() {
  const me = store.me.id;
  const all = periodGoals();
  const owned = all.filter(g => g.ownerId === me && !isPersonalRoot(g)).sort(byAttention);
  const joined = all.filter(g => g.memberIds.includes(me) && !isPersonalRoot(g)).sort(byAttention);
  const personal = all.filter(g => isPersonalRoot(g) && (g.ownerId === me || g.memberIds.includes(me))).sort(byAttention);
  return {
    owned,
    joined,
    personal
  };
}

function statusPills({ owned, joined, personal }) {
  const linked = [...owned, ...joined, ...personal];
  if (!linked.length) return <Ui as="span" className={"muted small"}>{"所选月份暂无关联目标"}</Ui>;
  const me = store.me.id;
  const open = g => g.stat && g.stat.status !== 'done' && !g.doneAt;
  const count = st => linked.filter(g => g.stat?.status === st).length;
  const help = linked.filter(g => (g.stat?.signal === 'help' || g.stat?.blocked) && g.stat.status !== 'done').length;
  const stale = linked.filter(g => open(g) && g.stat.stale && g.ownerId === me).length;
  const risk = count('risk');
  const watch = count('watch');
  const done = count('done');
  const pills = [];
  if (owned.length) pills.push(<Ui as="span" className={"chip tone-info sm"} key={"own"}>{"负责 "}{owned.length}</Ui>);
  if (joined.length) pills.push(<Ui as="span" className={"chip tone-muted sm"} key={"join"}>{"参与 "}{joined.length}</Ui>);
  if (help) pills.push(<Ui as="span" className={"chip tone-help sm"} key={"help"}>{icon('life-buoy')}{help}{" 需支持"}</Ui>);
  if (risk) pills.push(<Ui as="span" className={"chip tone-risk sm"} key={"risk"}>{icon('triangle-alert')}{risk}{" 落后"}</Ui>);
  if (watch) pills.push(<Ui as="span" className={"chip tone-watch sm"} key={"watch"}>{icon('hourglass')}{watch}{" 稍慢"}</Ui>);
  if (stale) pills.push(<Ui as="span" className={"chip tone-quiet sm"} key={"stale"}>{icon('clock')}{stale}{" 待更新"}</Ui>);
  if (done) pills.push(<Ui as="span" className={"chip tone-done sm"} key={"done"}>{icon('party-popper')}{done}{" 达成"}</Ui>);
  if (!help && !risk && !watch && !stale && count('ok') > 0) {
    pills.push(<Ui as="span" className={"chip tone-ok sm"} key={"ok"}>{icon('sun')}{"节奏稳健"}</Ui>);
  }
  return <Ui as="div" className={"hero-pills"}>{joinNodes(pills, '')}</Ui>;
}

function unreadPill() {
  const n = store.notificationsUnread || 0;
  if (!n) return null;
  return <Ui as="button" type={"button"} className={"away-pill unread-pill"} data-act={"open-notifications"} data-filter={"unread"} title={"打开右上角消息中心查看并回复"}>
    {icon('bell')}
    <Ui as="span">{n}{" 条新提醒"}</Ui>
    {icon('chevron-right')}
  </Ui>;
}

function awayPill() {
  const a = awaySummary();
  if (!a) return null;
  const parts = [
    a.help ? `${a.help} 求助` : '',
    a.achieved ? `${a.achieved} 达成` : '',
    a.progress ? `${a.progress} 新进展` : '',
    !a.help && !a.achieved && !a.progress && a.comments ? `${a.comments} 留言` : ''
  ].filter(Boolean).slice(0, 2);
  if (!parts.length) return null;
  return <Ui as="a" className={"away-pill"} href={"#/pulse"} title={"查看离开期间的团队动态"}>
    {icon('history')}
    <Ui as="span">{"新动态："}{parts.join(' · ')}</Ui>
    {icon('chevron-right')}
  </Ui>;
}

function rootChips({ owned, joined, personal }) {
  const roots = new Map();
  for (const g of [...owned, ...joined]) {
    const r = rootOf(g);
    if (r.scope === 'company') roots.set(r.id, r);
  }
  for (const g of personal) if (g.alignId && store.goals.get(g.alignId)) {
    const r = rootOf(store.goals.get(g.alignId));
    roots.set(r.id, r);
  }
  if (!roots.size) return '';
  return <Ui as="div" className={"roots"}><Ui as="span" className={"muted"}>{"支撑北极星"}</Ui>{joinNodes([...roots.values()].map(r => <Ui as="a" className={`root-chip tone-${r.stat?.status === 'done' ? 'done' : r.stat?.status || 'muted'}`} href={`#/g/${esc(r.id)}`} key={r.id}><Ui as="i" className={"dot"} />{esc(r.title)}{r.stat?.completion !== null && r.stat?.completion !== undefined ? <Ui as="small">{pct(r.stat.completion)}</Ui> : null}{!goalMatchesMonth(r) ? <Ui as="small">{" · 路径上下文"}</Ui> : null}</Ui>), '')}</Ui>;
}

function blockerBanner() {
  const me = store.me.id;
  const team = teamSet();
  const candidates = periodGoals().filter(g => !g.context && g.stat && g.stat.status !== 'done' && g.stat.blocked && (g.stat.askUserId === me || g.ownerId === me || g.memberIds.includes(me) || team.has(g.ownerId) || isAdmin()));
  if (!candidates.length) return '';
  const directAsk = candidates.filter(g => g.stat?.askUserId === me);
  const myBlocked = candidates.filter(g => g.stat?.askUserId !== me && g.ownerId === me);
  const others = candidates.filter(g => g.stat?.askUserId !== me && g.ownerId !== me);
  const prioritized = [...directAsk, ...myBlocked, ...others].slice(0, 2);
  return <Ui as="section" className={"blocker-banner"} data-key={"blockers"} key={"blockers"} aria-label={"阻塞与支持求援置顶披露"}>
    <Ui as="header" className={"blocker-head"}>
      <Ui as="span" className={"chip tone-help sm"}>{icon('life-buoy')}{directAsk.length ? `${directAsk.length} 项点名请你支持` : `${candidates.length} 项阻塞待协同`}</Ui>
      <Ui as="a" className={"link"} href={"#/pulse?filter=help"}>{candidates.length > 2 ? `查看全部 ${candidates.length} 项 ` : '去处理 '}{icon('arrow-right')}</Ui>
    </Ui>
    <Ui as="div" className={"blocker-list"}>
      {joinNodes(prioritized.map(g => <Ui as="a" className={"blocker-item"} href={`#/g/${esc(g.id)}`} key={g.id}>
        {avatar(g.ownerId, 'xs')}
        <Ui as="b">{esc(person(g.ownerId).name)}</Ui>
        <Ui as="span" className={"blocker-goal"}>{"「"}{esc(g.title)}{"」"}</Ui>
        <Ui as="span" className={"blocker-reason"}>{esc(g.stat.blocker || '请求上级或跨部门支持')}</Ui>
        {g.stat.askUserId ? <Ui as="em" className={"tag"}>{g.stat.askUserId === me ? '求助于我' : `求助 ${esc(person(g.stat.askUserId).name)}`}</Ui> : null}
        {icon('chevron-right', 'chev')}
      </Ui>), '')}
    </Ui>
  </Ui>;
}

function handoverStrip() {
  if (!isAdmin()) return '';
  const n = periodGoals().filter(g => !person(g.ownerId).active).length;
  if (!n) return '';
  return <Ui as="a" className={"away warn compact-strip"} href={"#/admin/members?show=inactive"} data-key={"handover"} key={"handover"}>{icon('move-right')}<Ui as="span"><Ui as="b">{n}{" 个在途目标待交接"}</Ui>{" · 原负责人已离职，点此批量移交"}</Ui>{icon('arrow-right')}</Ui>;
}

// 新人「3 分钟三层对齐引导」：公司当期北极星 → 本部门核心战役 → 你的首个行动
function onboarding({ owned, joined }) {
  if (store.onboarded) return '';
  const first = [...owned, ...joined].find(g => g.perms.checkin && !g.stat.childCount && !g.doneAt) || owned[0] || joined[0] || null;
  const companyRoots = periodGoals().filter(g => !g.parentId && g.scope === 'company');
  const topStar = first ? rootOf(first) : companyRoots[0] || null;
  const deptGoal = first && first.parentId ? getGoal(first.parentId) : null;
  const me = person(store.me.id);
  return <Ui as="section" className={"onboard"} data-key={"onboard"} key={"onboard"}>{"\n    "}<Ui as="img" src={"/assets/brand/ip-full.webp"} alt={""} width={"112"} height={"114"} />{"\n    "}<Ui as="div">{"\n      "}<Ui as="h2">{"欢迎加入锅气家族 · 3 分钟看清你的目标位置"}</Ui>{"\n      "}<Ui as="ol" className={"onboard-layers"}>{"\n        "}<Ui as="li"><Ui as="b">{"1"}</Ui><Ui as="span"><Ui as="em">{"公司当期北极星"}</Ui>{"："}{topStar ? <>{"「"}{esc(topStar.title)}{"」"}{topStar.kind === 'measure' ? `（${plainUnit(topStar.target, topStar.unit)}）` : ''}{topStar.guardrail ? ` · 护栏：${esc(topStar.guardrail)}` : ''}</> : '去“目标地图”查看当期方向'}</Ui>{topStar ? <Ui as="a" className={"link"} href={`#/g/${esc(topStar.id)}`}>{"看全景"}</Ui> : ''}</Ui>{"\n        "}<Ui as="li"><Ui as="b">{"2"}</Ui><Ui as="span"><Ui as="em">{esc(me.dept || '本团队')}{"核心战役"}</Ui>{"："}{deptGoal && deptGoal.id !== topStar?.id ? <>{esc(person(deptGoal.ownerId).name)}{" 负责「"}{esc(deptGoal.title)}{"」"}</> : me.managerId ? <>{"与直属上级 "}{esc(person(me.managerId).name)}{" 对齐重点路径"}</> : '与团队伙伴一起承接关键路径'}</Ui></Ui>{"\n        "}<Ui as="li"><Ui as="b">{"3"}</Ui><Ui as="span"><Ui as="em">{"你的首个行动"}</Ui>{"："}{first ? <>{"「"}{esc(first.title)}{"」——点卡片“记进展”即可更新，遇卡点标“遇阻碍”求助。"}</> : '可发起自主目标，或去目标地图加入协作。'}</Ui>{first ? <Ui as="button" type={"button"} className={"btn soft sm"} data-act={"checkin"} data-id={esc(first.id)}>{icon('pencil')}{"试着记第一笔"}</Ui> : <Ui as="button" type={"button"} className={"btn ghost sm"} data-act={"new-goal"}>{icon('plus')}{"新建一个"}</Ui>}</Ui>{"\n      "}</Ui>{"\n      "}<Ui as="button" type={"button"} className={"btn primary sm"} data-act={"onboard-done"}>{icon('check')}{"知道了，开始用"}</Ui>{"\n    "}</Ui>{"\n  "}</Ui>;
}

function teamGlance() {
  if (!isLead()) return '';
  const rows = teamSummaries();
  if (!rows.length) return '';
  const unassigned = rows.filter(r => !r.s.linked.length).length;
  const care = rows.filter(r => ['help', 'risk', 'stale', 'watch'].includes(r.s.worst));
  const order = {
    help: 0,
    risk: 1,
    stale: 2,
    watch: 3
  };
  care.sort((a, b) => order[a.s.worst] - order[b.s.worst]);
  const count = key => rows.filter(r => r.s[key] > 0).length;
  return <Ui as="section" className={"glance"} data-key={"glance"} key={"glance"}><Ui as="header" className={"sec-head"}><Ui as="h2">{isAdmin() ? '团队与组织' : '我的团队'}<Ui as="small">{rows.length}{" 人"}</Ui></Ui><Ui as="a" className={"link"} href={"#/team"}>{"看全部 "}{icon('arrow-right')}</Ui></Ui>{"\n    "}<Ui as="div" className={"glance-stats"}>{"\n      "}<Ui as="span"><Ui as="b">{rows.filter(r => r.s.worst === 'ok' || r.s.worst === 'done').length}</Ui>{"人顺利"}</Ui>{"\n      "}<Ui as="span" className={"t-help"}><Ui as="b">{count('help')}</Ui>{"人需支持"}</Ui>{"\n      "}<Ui as="span" className={"t-risk"}><Ui as="b">{count('risk')}</Ui>{"人有落后"}</Ui>{"\n      "}<Ui as="span" className={"t-watch"}><Ui as="b">{count('watch')}</Ui>{"人稍慢"}</Ui>{"\n      "}<Ui as="span" className={"t-quiet"}><Ui as="b">{count('stale')}</Ui>{"人待更新"}</Ui>{unassigned > 0 && <Ui as="a" className="link" href="#/team?filter=none">{unassigned} 人暂无目标{icon('arrow-right')}</Ui>}{"\n    "}</Ui>{"\n    "}{care.length ? <Ui as="div" className={"glance-list"}>{joinNodes(care.slice(0, 6).map(({
        p,
        s
      }) => <Ui as="a" className={"glance-row"} href={`#/p/${p.id}`} data-key={`gl-${p.id}`} key={`gl-${p.id}`}>{avatar(p.id, 'sm')}<Ui as="span" className={"grow"}><Ui as="b">{esc(p.name)}</Ui><Ui as="small">{esc(p.title || p.dept)}</Ui></Ui>{worstChip(s)}</Ui>), '')}</Ui> : <Ui as="p" className={"muted small"}>{"所选月份暂无需要跟进的目标。"}</Ui>}{"\n  "}</Ui>;
}

function list(key, goals, emptyHtml) {
  if (!goals.length) return emptyHtml;
  const open = expanded.has(key);
  const shown = open ? goals : goals.slice(0, MAX);
  return <><Ui as="div" className={"grid"}>{joinNodes(shown.map(g => goalCard(g)), '')}</Ui>{goals.length > MAX ? <Ui as="button" type={"button"} className={"btn ghost sm more-btn"} data-act={"toggle-list"} data-list={key}>{open ? <>{icon('chevron-up')}{"收起"}</> : <>{icon('chevron-down')}{"展开全部 "}{goals.length}{" 个"}</>}</Ui> : ''}</>;
}

export default {
  title: () => '我的',
  enter() { expanded.clear(); },
  render() {
    const data = lists();
    const me = person(store.me.id);
    const first = me.name.length > 2 && /^[\u4e00-\u9fa5]+$/.test(me.name) ? me.name.slice(-2) : me.name;
    const linkedAll = [...data.owned, ...data.joined, ...data.personal];
    const showSnapshotEntry = canAccessReview(store.me.id) && store.access?.managementRole !== 'system_admin';
    return <>{"\n    "}<Ui as="div" className={"page home"}>{"\n      "}<Ui as="section" className={"hero clean compact"} data-key={"hero"} key={"hero"}>{"\n        "}<Ui as="div" className={"hero-bar-main"}>{"\n          "}<Ui as="div" className={"hero-greet"}>{"\n            "}<Ui as="h1">{greeting()}{"，"}{esc(first)}</Ui>{"\n            "}{statusPills(data)}{"\n          "}</Ui>{"\n          "}<Ui as="div" className={"hero-bar-tools"}>{"\n            "}{unreadPill()}{"\n            "}{awayPill()}{"\n            "}{showSnapshotEntry && <a className="chip tone-info sm hero-results-link" href={resultsHash(store.me.id,{from:shiftMonth(store.month,-2) || '0001-01',to:store.month})}>{icon('trending-up')}跨周期成果</a>}{showSnapshotEntry ? <Ui as="a" className={"chip tone-brand sm hero-snap-link"} href={`#/p/${store.me.id}/review`}>{icon('trophy')}{"周期成果快照"}</Ui> : null}{"\n          "}</Ui>{"\n        "}</Ui>{"\n        "}{rootChips(data)}{"\n      "}</Ui>{"\n      "}{onboarding(data)}{"\n      "}{blockerBanner()}{"\n      "}{handoverStrip()}{"\n      "}{linkedAll.length ? <>{"\n        "}{section('我负责的', data.owned.length, list('owned', data.owned, <Ui as="p" className={"inline-empty"}>{icon('target')}{"本月暂无你直接负责的公司目标"}</Ui>), { id: 'owned' })}{"\n        "}{data.joined.length ? section('我参与的', data.joined.length, list('joined', data.joined, ''), { id: 'joined' }) : ''}{"\n        "}{teamGlance()}{"\n        "}{section('我的自主目标', data.personal.length, list('personal', data.personal, <Ui as="p" className={"inline-empty"}>{icon('sprout')}{"个人想推进的探索，可挂靠组织目标表明方向，不计入公司汇总"}</Ui>), {
          id: 'personal',
          action: <Ui as="button" type={"button"} className={"btn soft sm"} data-act={"new-goal"} data-scope={"personal"}>{icon('plus')}{"发起自主目标"}</Ui>
        })}{"\n      "}</> : <>{"\n        "}{teamGlance()}{"\n        "}{emptyState({
          image: 'ip-think',
          title: '所选月份暂无关联目标',
          text: '可以切换月份查看其他周期，或去目标地图加入协作、发起自主目标。',
          action: <Ui as="div" className={"row-btns"}><Ui as="a" className={"btn primary"} href={"#/map"}>{"打开目标地图"}</Ui><Ui as="button" type={"button"} className={"btn soft"} data-act={"new-goal"} data-scope={"personal"}>{icon('plus')}{"发起自主目标"}</Ui></Ui>
        })}{"\n      "}</>}{"\n    "}</Ui></>;
  },
  actions: {
    'toggle-list': (el, event, ctx) => {
      const key = el.dataset.list;
      expanded.has(key) ? expanded.delete(key) : expanded.add(key);
      ctx.refresh();
    }
  }
};
