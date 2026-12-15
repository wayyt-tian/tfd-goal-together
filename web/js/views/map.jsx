import {previousPlans} from '../reuse.jsx';
import {setPageQuery} from "../page-state.js";
import { Ui, joinNodes } from "../react-runtime.jsx";
// 目标地图：最上层放公司北极星，支持按部门过滤关注路径与长列表分页展开。
import { store, isAdmin, person, children, periodGoals, periodTreeIds, goalMatchesMonth } from "../store.js";
import { esc, icon, pct, avatar, statusChip, flags, emptyState } from "../ui.jsx";
import { northStar, byAttention, needsCare, pathText, goalCard, section, flashAttr } from "./cards.jsx";
import { ticker } from "./feed.jsx";
import { assistantCard } from "./insights.jsx";

const CARE_PAGE = 8;
const state = {
  allPersonal: false,
  dept: '',
  careLimit: CARE_PAGE
};

function topDeptIdOf(deptId) {
  let d = store.departments.find(x => x.id === deptId);
  while (d && d.parentId) d = store.departments.find(x => x.id === d.parentId) || null;
  return d ? d.id : deptId;
}

function goalInDept(g, topDeptId) {
  if (!topDeptId) return true;
  const target = Number(topDeptId);
  if ((g.orgIds || []).some(id => topDeptIdOf(id) === target)) return true;
  const ownerDept = person(g.ownerId)?.departmentId;
  if (ownerDept !== null && ownerDept !== undefined && topDeptIdOf(ownerDept) === target) return true;
  for (const k of children(g.id)) if (goalInDept(k, topDeptId)) return true;
  return false;
}

function careList() {
  const leaves = periodGoals()
    .filter(g => !g.context && g.stat && !g.stat.childCount && needsCare(g) && goalInDept(g, state.dept))
    .sort(byAttention);
  if (!leaves.length) return <Ui as="div" className={"soft-empty ok"}>{icon('sun')}<Ui as="span">{state.dept ? '该部门在所选月份没有需要特别关注的末端目标。' : '所选月份没有需要特别关注的末端目标。'}</Ui></Ui>;
  const shown = leaves.slice(0, state.careLimit);
  return <>
    <Ui as="div" className={"care-list"}>{joinNodes(shown.map(g => <Ui as="a" className={"care-row"} href={`#/g/${esc(g.id)}`} data-key={`care-${esc(g.id)}`} key={`care-${esc(g.id)}`} {...flashAttr(g.id)}>{"\n    "}{avatar(g.ownerId, 'sm')}<Ui as="span" className={"grow"}><Ui as="b">{esc(g.title)}</Ui><Ui as="small">{esc(person(g.ownerId).name)}{g.stat.blocker ? ` · 卡点：${esc(g.stat.blocker)}` : <>{" · "}{pathText(g, { max: 2 })}</>}</Ui></Ui>{"\n    "}<Ui as="span" className={"care-flags"}>{['risk', 'watch'].includes(g.stat.status) ? statusChip(g.stat, {
          small: true
        }) : ''}{flags(g.stat, {
          compact: true
        })}</Ui></Ui>), '')}</Ui>
    {leaves.length > state.careLimit ? <Ui as="button" type={"button"} className={"btn ghost sm more-btn"} data-act={"more-care"}>{icon('chevron-down')}{"再显示 "}{Math.min(CARE_PAGE, leaves.length - state.careLimit)}{" 项（共 "}{leaves.length}{" 项）"}</Ui> : null}
  </>;
}
export default {
  title: () => '目标地图',
  enter(params){state.dept=store.departments.some(d=>!d.parentId && String(d.id)===params.query?.dept) ? params.query.dept : '';state.allPersonal=params.query?.personal==='all';state.careLimit=CARE_PAGE;},
  render() {
    const treeIds = periodTreeIds();
    const tree = [...store.goals.values()].filter(g => treeIds.has(g.id));
    const allRoots = tree.filter(g => !g.parentId && g.scope === 'company').sort((a, b) => a.sort - b.sort || a.createdAt.localeCompare(b.createdAt));
    const roots = allRoots.filter(g => goalInDept(g, state.dept));
    const personal = tree.filter(g => g.scope === 'personal' && !g.parentId && goalInDept(g, state.dept)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const monthRoots = roots.filter(g => goalMatchesMonth(g));
    const samePeriod = monthRoots.every(g => g.startDate === monthRoots[0].startDate && g.endDate === monthRoots[0].endDate);
    const tp = monthRoots.length && samePeriod ? monthRoots[0].stat?.timeProgress ?? null : null;
    const reusable = !state.dept && previousPlans(store.month).length > 0;
    const partial = !isAdmin() && store.settings.openness !== 'open';
    const topDepts = store.departments.filter(d => !d.parentId);
    return <Ui as="div" className={"page map"}>{"\n      "}<Ui as="header" className={"page-head"} data-key={"head"} key={"head"}>{"\n        "}<Ui as="div"><Ui as="h1">{"目标地图"}</Ui><Ui as="p" className={"lead"}>{"从公司北极星逐层下探到部门战役与个人路径。"}</Ui></Ui>{"\n        "}<Ui as="div" className={"map-head-tools"}>{"\n          "}{reusable && <Ui as="button" type="button" className="btn soft sm" data-act="reuse-goal" data-month={store.month}>{icon('history')}沿用上月目标</Ui>}{topDepts.length > 1 ? <Ui as="select" className={"map-dept-select"} data-change={"map-dept"} aria-label={"按一级部门筛选地图"}><Ui as="option" value={""} selected={!state.dept}>{"全部业务部门"}</Ui>{joinNodes(topDepts.map(d => <Ui as="option" value={d.id} selected={state.dept === String(d.id)}>{esc(d.name)}</Ui>), '')}</Ui> : null}{"\n          "}{tp !== null ? <Ui as="div" className={"time-chip"}>{icon('hourglass')}<Ui as="span">{"本期时间已过 "}<Ui as="b">{pct(tp)}</Ui></Ui></Ui> : ''}{"\n        "}</Ui>{"\n      "}</Ui>{"\n      "}<Ui as="div" className={"ticker wide"}><Ui as="span" className={"ticker-label"}><Ui as="i" className={"live-dot live"} />{"刚刚"}</Ui><Ui as="div" className={"ticker-track"}>{ticker(1) || <Ui as="span" className={"muted"}>{"等第一条进展出现…"}</Ui>}</Ui><Ui as="a" className={"link"} href={"#/pulse"}>{"全部动态"}</Ui></Ui>{"\n      "}{partial ? <Ui as="p" className={"scope-note"}>{icon('eye')}{"地图展示与你和你的团队相关的路径；上层目标会完整显示，方便你看清方向。"}</Ui> : ''}{"\n      "}{roots.length ? <Ui as="div" className={"stars"}>{joinNodes(roots.map(northStar), '')}{isAdmin() && !state.dept ? <Ui as="button" type={"button"} className={"star add"} data-act={"new-goal"} data-scope={"company"}>{icon('plus')}<Ui as="b">{"添加公司目标"}</Ui><Ui as="small">{"比如“本月 GMV”“本季度浪花收入”"}</Ui></Ui> : ''}</Ui> : emptyState({
        image: 'ip-think',
        title: state.dept ? '该部门在所选月份暂无关联的北极星路径' : '所选月份还没有公司目标',
        text: state.dept ? '可以切换回“全部业务部门”查看公司全局北极星。' : isAdmin() ? (reusable ? '可从上方沿用上月目标，调整路径和分工，也可以重新建立公司目标。' : '为所选月份添加公司目标，再逐层拆给业务和成员。') : '可以切换月份查看其他周期。公司负责人设置好这个月的目标后，这里会出现对应地图。',
        action: state.dept ? <Ui as="button" type={"button"} className={"btn soft"} data-act={"reset-map-dept"}>{"查看全部部门"}</Ui> : isAdmin() ? <Ui as="button" type={"button"} className={"btn primary"} data-act={"new-goal"} data-scope={"company"}>{icon('plus')}{"添加公司目标"}</Ui> : ''
      })}{"\n      "}<Ui as="div" className={"two-col"}>{"\n        "}{section('所选月份需要关注', null, careList(), {
          id: 'care',
          hint: '阻塞求援、落后或很久没更新的末端目标'
        })}{"\n        "}{assistantCard({
          limit: 4,
          compact: true
        })}{"\n      "}</Ui>{"\n      "}{personal.length ? section(isAdmin() ? '大家发起的自主目标' : '自主目标', personal.length, <><Ui as="div" className={"grid"}>{joinNodes((state.allPersonal ? personal : personal.slice(0, 6)).map(g => goalCard(g, {
            showOwner: true,
            quick: false
          })), '')}</Ui>{personal.length > 6 ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"toggle-personal"}>{state.allPersonal ? <>{icon('chevron-up')}{"收起"}</> : <>{icon('chevron-down')}{"展开全部 "}{personal.length}{" 个"}</>}</Ui> : ''}</>, {
        id: 'personal',
        hint: '自己发起、自己维护进度，不计入公司汇总'
      }) : ''}{"\n    "}</Ui>;
  },
  actions: {
    'toggle-personal': (el, e, ctx) => {
      state.allPersonal = !state.allPersonal;
      setPageQuery({personal:state.allPersonal?'all':null});
      ctx.refresh();
    },
    'map-dept': (el, e, ctx) => {
      state.dept = el.value;
      setPageQuery({dept:state.dept});
      state.careLimit = CARE_PAGE;
      ctx.refresh();
    },
    'reset-map-dept': (el, e, ctx) => {
      state.dept = '';
      setPageQuery({dept:null});
      state.careLimit = CARE_PAGE;
      ctx.refresh();
    },
    'more-care': (el, e, ctx) => {
      state.careLimit += CARE_PAGE;
      ctx.refresh();
    }
  }
};
