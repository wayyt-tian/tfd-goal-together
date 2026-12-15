import { Ui, joinNodes, renderInto, setActionDispatcher } from "./react-runtime.jsx";
// 入口：启动 → 判断登录 → 外壳 + 路由 → 实时连接。
import { get, post, setCsrf, connectLive, modeBase } from "./api.js";
import { currentResultsHash } from './results-link.js';
import { store, subscribe, load, sync, setLive, setOnline, setCheer, setInlineOpen, person, goal as getGoal, isAdmin, isLead, isMine, isMember, teamSet, canManageSettings, canAccessReview, periodTreeIds } from "./store.js";
import { validMonth, shiftMonth, spansMonths, overlapsMonth, progressDate } from './period.js';
import { openReuse } from './reuse.jsx';
import { monthFilter } from './month-filter.jsx';
import { esc, icon, avatar, toast, celebrate, $, sheet } from "./ui.jsx";
import { openNewGoal, openCheckin, openSplit, openEdit, openMoveGoal, toggleJoin, reopen, cheer, voidCheckin } from "./forms.jsx";
import { leaveMode } from "./modes.jsx";
import { renderAuth } from "./views/auth.jsx";
import home from "./views/home.jsx";
import map from "./views/map.jsx";
import { feedSeed } from "./views/feed.jsx";
import { NotificationCenter, openNotificationCenter } from "./notifications.jsx";

const app = document.getElementById('app');
const VIEWS = { home, map };
const lazyViews = {
  goal: () => import('./views/goal.jsx'), team: () => import('./views/team.jsx'),
  results: () => import('./views/results.jsx'),
  person: () => import('./views/person.jsx'), pulse: () => import('./views/pulse.jsx'),
  account: () => import('./views/account.jsx'), records: () => import('./views/records.jsx'), admin: () => import('./views/admin.jsx')
};
let routeTicket = 0;
let current = {
  name: null,
  params: {}
};
let shellReady = false;
let paintQueued = false;
let pulseBadge = 0;
let disconnect = null;
export const morph = renderInto;

// ---------- 路由 ----------
function parseRoute() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, queryString = ''] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(queryString));
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return {
    name: 'home',
    params: { query }
  };
  if (parts[0] === 'map') return {
    name: 'map',
    params: { query }
  };
  if (parts[0] === 'g' && parts[1]) return {
    name: 'goal',
    params: {
      id: decodeURIComponent(parts[1]),
      tab: parts[2] || null,
      query
    }
  };
  if (parts[0] === 'team' && isLead()) return {
    name: 'team',
    params: { query }
  };
  if (parts[0] === 'p' && parts[1]) return {
    name: parts[2] === 'results' ? 'results' : 'person',
    params: {
      id: Number(parts[1]),
      tab: parts[2] || query.tab || 'goals',
      query
    }
  };
  if (parts[0] === 'pulse') return {
    name: 'pulse',
    params: { query }
  };
  if (parts[0] === 'me' && parts[1] === 'records') return {
    name: 'records',
    params: { query }
  };
  if (parts[0] === 'account') return { name: 'account', params: { query } };
  if (parts[0] === 'admin' && canManageSettings()) return {
    name: 'admin',
    params: {
      tab: parts[1] || 'members',
      query
    }
  };
  return {
    name: 'home',
    params: { query }
  };
}
export const navigate = hash => {
  if (location.hash !== hash) location.hash = hash;else route();
};
const ctx = {
  refresh: () => schedulePaint(),
  navigate,
  morph
};
const MONTH_VIEWS = new Set(['home', 'map', 'team', 'person', 'pulse', 'records', 'goal']);
function monthHash(hash, month) {
  const [path, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);
  params.set('month', month);
  return path + '?' + params.toString();
}
function changeMonth(month) {
  if (!validMonth(month) || month === store.month) return;
  const g = current.name === 'goal' ? getGoal(current.params.id) : null;
  const keep = spansMonths(g) && overlapsMonth(g, store.month) && overlapsMonth(g, month);
  navigate(monthHash(current.name === 'goal' && !keep ? '#/map' : location.hash || '#/', month));
}
async function route() {
  const ticket = ++routeTicket;
  const next = parseRoute();
  const previousMonth = store.month;
  if (MONTH_VIEWS.has(next.name)) {
    const requested = next.params.query.month;
    if (validMonth(requested)) store.month = requested;
    else if (next.name === 'goal' && !requested) {
      const g = getGoal(next.params.id);
      if (g && !periodTreeIds().has(g.id)) store.month = g.startDate.slice(0, 7);
    }
    if (previousMonth !== store.month) store.inlineOpen = null;
    next.params.query.month = store.month;
    const normalized = monthHash(location.hash || '#/', store.month);
    if (location.hash !== normalized) history.replaceState(null, '', normalized);
  }
  if (!VIEWS[next.name]) {
    try { VIEWS[next.name] = (await lazyViews[next.name]()).default; }
    catch { toast('页面加载失败，请刷新后重试。', 'error'); return; }
    if (ticket !== routeTicket) return;
  }
  const sameView = next.name === current.name && JSON.stringify(next.params) === JSON.stringify(current.params);
  if (sameView) return schedulePaint();
  const sameScreen = next.name === current.name && next.params.id === current.params.id;
  if (current.name && VIEWS[current.name].leave && !sameScreen) VIEWS[current.name].leave();
  current = next;
  if (previousMonth !== store.month) feedSeed().then(() => schedulePaint());
  if (next.name === 'pulse') {
    pulseBadge = 0;
  }
  VIEWS[next.name].enter?.(next.params, ctx);
  paint(!sameScreen);
  if (!sameScreen) window.scrollTo({
    top: 0
  });
}

// ---------- 外壳 ----------
const NAV = () => [['home', '#/', 'house', '我的'], ['map', '#/map', 'map', '目标地图'], ...(isLead() ? [['team', '#/team', 'users', '团队']] : []), ['pulse', '#/pulse', 'activity', '动态']];
function liveText() {
  if (store.live === 'live') return `实时同步中${store.online > 1 ? ` · ${store.online} 人在线` : ''}`;
  if (store.live === 'reconnecting') return '正在重新连接…';
  return '连接中…';
}
function roleLabel() {
  return isAdmin() ? '公司负责人' : store.access?.managementRole === 'system_admin' ? '系统管理员' : isLead() ? '业务负责人' : '成员';
}
function shellHtml() {
  const me = person(store.me.id);
  const showReview = canAccessReview(store.me.id) && store.access?.managementRole !== 'system_admin';
  return <>{"\n  "}<Ui as="header" className={"topbar"}><Ui as="div" className={"topbar-inner"}>{"\n    "}<Ui as="a" className={"brand"} href={"#/"} aria-label={"锅气家族 · 回到我的"}><Ui as="img" src={"/assets/brand/guoqi-logo-sm.webp"} alt={"锅气家族"} width={"126"} height={"32"} /><Ui as="span" className={"brand-sub"}>{"目标共创台"}</Ui></Ui>{"\n    "}<Ui as="nav" className={"nav"} aria-label={"主导航"} data-nav={""} />{"\n    "}<Ui as="div" className={"top-tools"}>{"\n      "}<Ui as="a" className={"live"} href={"#/pulse"} data-live={""} title={"新进展会自动出现，不用刷新"} />{"\n      "}<Ui as="div" className={"notif-anchor"} data-notif-center={""} />{"\n      "}{store.access.workbenchRole ? <Ui as="button" type={"button"} className={"btn ghost sm revenue-entry"} data-act={"open-chuanglang"} title={"进入创浪屿"}>{icon('waves')}<Ui as="span">{"创浪屿"}</Ui></Ui> : null}<Ui as="button" type={"button"} className={"btn primary sm new-btn"} data-act={"new-goal"} aria-label={"新建目标"}>{icon('plus')}<Ui as="span">{"新建"}</Ui></Ui>{"\n      "}<Ui as="details" className={"menu me-menu"} data-keep={""}>{"\n        "}<Ui as="summary" aria-label={"我的账号"}>{avatar(store.me.id, 'md')}</Ui>{"\n        "}<Ui as="div" className={"menu-pop"}>{"\n          "}<Ui as="div" className={"menu-head"}>{avatar(store.me.id, 'lg')}<Ui as="div"><Ui as="b">{esc(me.name)}</Ui><Ui as="small">{esc(me.title || me.dept)}{" · "}{roleLabel()}</Ui></Ui></Ui>{"\n          "}<Ui as="a" href={`#/p/${store.me.id}`}>{icon('user-round')}{"我的主页"}</Ui>{"\n          "}{showReview ? <Ui as="a" href={`#/p/${store.me.id}/review`}>{icon('trophy')}{"周期成果快照"}</Ui> : null}{"\n          "}<Ui as="a" href={"#/me/records"}>{icon('history')}{"我记过的进展"}</Ui>{"\n          "}{store.access.workbenchRole ? <Ui as="button" type={"button"} data-act={"open-chuanglang"}>{icon('waves')}{"创浪屿"}</Ui> : null}<Ui as="a" href={"#/account"}>{icon('lock')}{"账户设置"}</Ui>{"\n          "}{canManageSettings() ? <Ui as="a" href={"#/admin"}>{icon('settings')}{"设置与成员"}</Ui> : ''}{"\n          "}<Ui as="button" type={"button"} data-act={"help"}>{icon('lightbulb')}{"怎么用"}</Ui>{"\n          "}{store.availableModes?.length > 1 ? <Ui as="button" type={"button"} data-act={"switch-mode"}>{icon('refresh-cw')}{store.demo ? '切换到正式使用' : '体验演示'}</Ui> : null}{store.demo ? <Ui as="button" type={"button"} data-act={"switch-persona"}>{icon('refresh-cw')}{"换一个演示身份"}</Ui> : ''}{"\n          "}<Ui as="button" type={"button"} data-act={"logout"}>{icon('log-out')}{"退出登录"}</Ui>{"\n        "}</Ui>{"\n      "}</Ui>{"\n    "}</Ui>{"\n  "}</Ui></Ui>{"\n  "}{store.demo ? <Ui as="div" className={"demo-ribbon"}>{icon('sparkles')}{"演示模式：人物和数字都是虚构的"}{store.demoLive ? '，系统会模拟同事实时更新' : ''}{" "}<Ui as="button" type={"button"} className={"link"} data-act={"switch-persona"}>{"换个身份看看"}</Ui></Ui> : ''}{"\n  "}<Ui as="div" className="month-filter-wrap" data-period="" hidden={true} /><Ui as="main" id={"main"} tabIndex={"-1"} />{"\n  "}<Ui as="nav" className={"tabbar"} aria-label={"底部导航"} data-tabbar={""} />{"\n  "}<Ui as="button" type={"button"} className={"fab"} data-act={"new-goal"} aria-label={"新建目标"}>{icon('plus')}</Ui></>;
}
function navHtml(mobile) {
  return [joinNodes(NAV().map(([name, href, ic, label]) => {
    const on = current.name === name || name === 'map' && current.name === 'goal' || ['person', 'results'].includes(current.name) && (current.params.id === store.me.id ? name === 'home' : name === 'team');
    const count = name === 'pulse' && current.name !== 'pulse' ? pulseBadge : 0;
    const badge = count > 0 ? <Ui as="em" className={"badge"} aria-label={`${count} 条新动态`}>{count > 99 ? '99+' : count}</Ui> : '';
    return <Ui as="a" href={href} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{icon(ic)}<Ui as="span">{label}</Ui>{badge}</Ui>;
  }), ''), mobile ? '' : ''];
}
function paintChrome() {
  const nav = $('[data-nav]'),
    tab = $('[data-tabbar]'),
    live = $('[data-live]'),
    notif = $('[data-notif-center]');
  if (nav) morph(nav, navHtml(false));
  if (tab) morph(tab, navHtml(true));
  if (live) live.setAttribute("aria-label", liveText());
  if (live) morph(live, <><Ui as="i" className={`live-dot ${store.live}`} /><Ui as="span">{liveText()}</Ui></>);
  if (notif) morph(notif, <NotificationCenter userId={store.me.id} revision={store.seq} unread={store.notificationsUnread || 0} />);
  const period = $('[data-period]');
  if (!period) return;
  period.hidden = !MONTH_VIEWS.has(current.name);
  if (!period.hidden) morph(period, monthFilter({ detail: current.name === 'goal' ? getGoal(current.params.id) : null }));
}
function schedulePaint() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    paint(false);
  });
}
function paint(fresh) {
  if (!shellReady) return;
  paintChrome();
  const view = VIEWS[current.name];
  if (!view) return;
  const main = $('#main');
  if (!view || !main) return;
  const html = view.render(current.params, ctx);
  if (fresh) {
    renderInto(main, html);
    main.classList.remove('enter');
    void main.offsetWidth;
    main.classList.add('enter');
  } else morph(main, html);
  flashChanged(main);
  view.after?.(main, current.params, ctx);
  document.title = `${view.title?.(current.params) || '锅气家族'} · 目标共创台`;
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function flashChanged(root) {
  for (const el of root.querySelectorAll('[data-flash]')) {
    const at = el.dataset.flash;
    if (el._flash === at || Date.now() - Number(at) > 4000) continue;
    el._flash = at;
    if (calm.matches || !el.animate) continue;
    el.animate([{
      boxShadow: '0 0 0 0 rgba(255,106,46,.0)',
      backgroundColor: 'rgba(255,195,77,.28)'
    }, {
      boxShadow: '0 0 0 6px rgba(255,106,46,.10)',
      offset: 0.3
    }, {
      boxShadow: '0 0 0 0 rgba(255,106,46,0)',
      backgroundColor: ''
    }], {
      duration: 1800,
      easing: 'ease-out'
    });
  }
}

// ---------- 实时提醒：只提醒和你有关的事，其余安静地出现在动态里 ----------
function related(g) {
  return g && (isMine(g) || isMember(g) || teamSet().has(g.ownerId));
}
function notify(events) {
  for (const e of events) {
    if (e.actorId === store.me.id || e.data?.simulatedQuiet) continue;
    const actor = esc(person(e.actorId).name);
    const g = getGoal(e.goalId);
    const title = esc(e.data?.title || g?.title || '');
    if (e.type === 'goal.achieved' && g && (related(g) || !g.parentId)) celebrate(`「${title}」达成啦！`);
    else if (e.type === 'checkin.created' && (e.data?.signal === 'help' || e.data?.confidence === 'low' || e.data?.askUserId === store.me.id) && g && (e.data?.askUserId === store.me.id || isMine(g) || teamSet().has(g.ownerId) || teamSet().has(e.actorId))) toast(`${actor} 在「${title}」上需要支持${e.data?.blocker ? '：' + esc(e.data.blocker) : ''}`, 'help', {
      ms: 5200
    });
    else if (e.type === 'goal.created' && e.data?.reused && e.data.myPlanIds?.length) {
      const linked = e.data.myPlanIds.map(getGoal).filter(Boolean);
      if (linked.length) toast(actor + ' 邀请你参与新一期计划「' + linked[0].title + '」' + (linked.length > 1 ? '等 ' + linked.length + ' 项' : ''), 'ok', {ms:5200});
    }
    else if (['goal.created', 'goal.split'].includes(e.type) && (e.data?.ownerIds || []).includes(store.me.id)) toast(`${actor} 邀请你负责「${title}」`, 'ok', {
      ms: 5200
    });
    else if (e.type === 'member.joined' && g && isMine(g)) toast(`${actor} 加入了你的「${title}」`, 'ok');
  }
}
let shellSignature = '';
const signature = () => joinNodes([store.me.id, person(store.me.id).name, person(store.me.id).title, store.access.role, store.access.workbenchRole, store.demo, store.demoLive], '|');
subscribe(kind => {
  if (kind === 'live') { if (shellReady) paintChrome(); return; }
  if (kind === 'load' && shellReady && signature() !== shellSignature) {
    shellSignature = signature();
    renderInto(app, shellHtml());
    if (current.name) {
      VIEWS[current.name].onStore?.(kind, current.params, ctx);
      paint(true);
    }
    return;
  }
  if (kind === 'delta' && store.lastEvents?.length) {
    const others = store.lastEvents.filter(e => e.actorId !== store.me.id);
    if (current.name !== 'pulse') pulseBadge += others.length;
    notify(store.lastEvents);
  }
  if (current.name) VIEWS[current.name].onStore?.(kind, current.params, ctx);
  schedulePaint();
});

// ---------- 全局操作（data-act） ----------
async function signOut() {
  try {
    await post('/api/logout', {});
  } catch (error) {
    if (error.status !== 401) return toast('未能退出登录，请刷新后重试。', 'error');
  }
  disconnect?.();
  history.replaceState(null, '', modeBase + '/' + currentResultsHash());
  location.reload();
}

const ACTIONS = {
  'month-select': el => {
    if (validMonth(el.value)) changeMonth(el.value);
    else el.value = store.month;
  },
  'month-shift': el => changeMonth(shiftMonth(store.month, Number(el.dataset.offset))),
  'month-current': () => changeMonth(store.today.slice(0, 7)),
  'reuse-goal': el => openReuse(el.dataset.id, el.dataset.month),
  'new-goal': el => {
    const parentId = el.dataset.parent || (current.name === 'goal' && getGoal(current.params.id)?.perms.child && el.classList.contains('fab') ? current.params.id : null);
    openNewGoal({
      parentId,
      ownerId: Number(el.dataset.owner) || store.me.id,
      scope: el.dataset.scope || null,
      kind: el.dataset.kind || null
    });
  },
  'open-notifications': el => openNotificationCenter(el.dataset.filter || null),
  'inline-checkin': el => {
    const g = getGoal(el.dataset.id);
    if (!g) return;
    if (store.month !== store.today.slice(0, 7) || progressDate(g, store.month, store.today) !== store.today) return openCheckin(g.id);
    setInlineOpen(el.dataset.id);
  },
  checkin: el => openCheckin(el.dataset.id),
  comment: el => openCheckin(el.dataset.id, {
    comment: true
  }),
  split: el => openSplit(el.dataset.id),
  edit: el => openEdit(el.dataset.id),
  'move-goal': el => openMoveGoal(el.dataset.id),
  join: el => toggleJoin(el.dataset.id),
  reopen: el => reopen(el.dataset.id),
  cheer: el => cheer(Number(el.dataset.seq), el),
  'void-checkin': async el => {
    if (await voidCheckin(el.dataset.id, el.dataset.restore === '1')) VIEWS[current.name].onStore?.('records', current.params, ctx);
  },
  go: el => navigate(el.dataset.href),
  reload: () => location.reload(),
  logout: signOut,
  'switch-mode': () => leaveMode(store.demo ? 'formal' : 'demo'),
  'switch-persona': signOut,
  'open-chuanglang': async () => {
    const target = window.open('about:blank', '_blank');
    if (target) target.opener = null;
    try {
      const { url } = await get('/api/chuanglang/jump');
      if (!url) throw new Error('创浪屿入口暂未配置。');
      if (target) target.location.replace(url);
      else window.location.assign(url);
    } catch (error) {
      target?.close();
      toast(error.message, 'error');
    }
  },
  help: () => openHelp(),
  'onboard-done': async () => {
    store.onboarded = true;
    schedulePaint();
    try {
      await post('/api/me/seen', {
        onboarded: true
      });
    } catch {/* 下次再记 */}
  }
};
setActionDispatcher((name, el, event) => {
  const handler = ACTIONS[name] || VIEWS[current.name]?.actions?.[name];
  return handler?.(el, event, ctx);
});
// 点菜单外面时收起菜单
document.addEventListener('click', event => {
  for (const menu of document.querySelectorAll('details.menu[open]')) if (!menu.contains(event.target)) menu.removeAttribute('open');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') for (const menu of document.querySelectorAll('details.menu[open]')) menu.removeAttribute('open');
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.querySelector('dialog[open]');
  if (!typing && shellReady && event.key === 'n' && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    openNewGoal({});
  }
});
function openHelp() {
  sheet({
    title: '三句话学会用',
    subtitle: '不需要培训，按下面的节奏来就好',
    body: <><Ui as="ol" className={"help-steps"}>{"\n      "}<Ui as="li">{icon('house')}<Ui as="div"><Ui as="b">{"“我的”是你的起点"}</Ui><Ui as="p">{"你负责的、参与的、自主发起的目标都在这里，顶上清晰展示所支撑的公司北极星与护栏要求。"}</Ui></Ui></Ui>{"\n      "}<Ui as="li">{icon('zap')}<Ui as="div"><Ui as="b">{"卡片“记进展”两步更新"}</Ui><Ui as="p">{"直接填入新增数字与周度信心；蓄水期可标“有把握”校准节奏，遇卡点标“遇阻碍”一键请求支持。"}</Ui></Ui></Ui>{"\n      "}<Ui as="li">{icon('git-fork')}<Ui as="div"><Ui as="b">{"计入上级总额 + 支撑指标"}</Ui><Ui as="p">{"同单位子目标默认加进上级总额；不同单位的过程指标（如转化率、新客数）或关键动作单独看完成率。"}</Ui></Ui></Ui>{"\n    "}</Ui>{"\n    "}<Ui as="div" className={"legend"}><Ui as="b">{"状态与标签怎么读"}</Ui><Ui as="p"><Ui as="span" className={"chip tone-ok sm"}>{icon('sun')}{"顺利"}</Ui>{" 进度或信心达标\u3000"}<Ui as="span" className={"chip tone-watch sm"}>{icon('hourglass')}{"稍慢"}</Ui>{" 需盯紧节奏\u3000"}<Ui as="span" className={"chip tone-help sm"}>{icon('life-buoy')}{"遇阻碍"}</Ui>{" 已披露卡点求援"}</Ui>{"\n    "}<Ui as="p"><Ui as="span" className={"chip tone-stretch sm"}>{icon('zap')}{"挑战突破"}</Ui>{" 鼓励冲刺高难度目标（70%+ 即高价值突破），与底线承诺目标清晰区分。"}</Ui></Ui></>,
    footer: <Ui as="button" type={"button"} className={"btn primary"} data-close={""}>{"知道了"}</Ui>,
    // 打开帮助前账号菜单已收起，关闭时回到仍可见的头像入口。
    onClose: () => $('.me-menu > summary')?.focus({ preventScroll: true })
  });
}

// ---------- 启动 ----------
function startApp(data, csrf) {
  setCsrf(csrf);
  load(data);
  shellReady = true;
  shellSignature = signature();
  renderInto(app, shellHtml());
  current = {
    name: null,
    params: {}
  };
  route();
  feedSeed().then(() => schedulePaint());
  disconnect?.();
  disconnect = connectLive({
    onSeq: seq => {
      if (seq === null || seq > store.seq) sync();
    },
    onCheer: data => {
      setCheer(data.seq, data.by === store.me.id ? {
        count: data.count,
        cheered: data.on
      } : {
        count: data.count
      });
      if (data.on && data.actorId === store.me.id && data.by !== store.me.id) toast(`${esc(person(data.by).name)} 给你的进展点了个赞`, 'cheer', {
        image: '/assets/brand/ip-thumbs.webp'
      });
    },
    onPresence: setOnline,
    onState: setLive
  });
  if (!store.demo) {
    post('/api/me/seen', {
      seq: store.seq
    }).catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') post('/api/me/seen', {
        seq: store.seq
      }).catch(() => {});
    });
  }
}
addEventListener('hashchange', event => {
  // 账户入口不属于业务路由；同页打开链接时重新启动认证页。
  const credentialEntry = /^#\/(?:activate|join)(?:\?|$)/;
  if (credentialEntry.test(location.hash) || (!shellReady && event.oldURL && credentialEntry.test(new URL(event.oldURL).hash))) {
    location.reload();
    return;
  }
  if (shellReady) route();
});
setInterval(() => {
  if (shellReady && document.visibilityState === 'visible') schedulePaint();
}, 30000);

function resumeSignIn() {
  const results = currentResultsHash();
  if (results) {
    history.replaceState(null, '', modeBase + '/' + results);
    return false;
  }
  const value = new URLSearchParams(location.search).get('signin_return');
  if (!value) return false;
  let target;
  try { target = new URL(value, location.origin); } catch { return false; }
  if (target.origin !== location.origin || target.username || target.password || target.pathname !== modeBase + '/api/chuanglang/authorize') return false;
  location.replace(target.href);
  return true;
}
async function boot() {
  try {
    const session = await get('/api/session');
    if (session.authenticated && !location.hash.startsWith('#/activate') && !location.hash.startsWith('#/join')) {if(resumeSignIn())return;return startApp(session.data, session.csrf);}
    renderAuth(app, session, ({
      data,
      csrf
    }) => {
      if (location.hash.startsWith('#/join')) history.replaceState(null, '', location.pathname + '#/');
      if(!resumeSignIn())startApp(data, csrf);
    });
  } catch (error) {
    renderInto(app, <Ui as="div" className={"boot error"}><Ui as="img" src={"/assets/brand/ip-think.webp"} alt={""} width={"140"} /><Ui as="p">{esc(error.message || '暂时打不开，请稍后刷新。')}</Ui><Ui as="button" className={"btn primary"} type={"button"} data-act={"reload"}>{"刷新"}</Ui></Ui>);
  }
}
addEventListener('focus',()=>{if(shellReady)sync();});
boot();
