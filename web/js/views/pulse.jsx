import {setPageQuery} from "../page-state.js";
import { Ui, joinNodes } from "../react-runtime.jsx";
// 动态与节奏洞察：支持“与我及阻塞”高信噪比聚焦筛选，协作确认与回复都在原地完成。
import { get, getEventHead } from "../api.js";
import { store, isLead, eventMatchesMonth } from "../store.js";
import { icon } from "../ui.jsx";
import { grouped } from "./feed.jsx";
import { assistantCard } from "./insights.jsx";

const s = {
  filter: 'all', month: null, active: false, items: [], next: null,
  loaded: false, loadingMore: false, error: '', timer: null, token: 0
};
function reset() {
  s.token++;
  s.items = [];
  s.next = null;
  s.loaded = false;
  s.loadingMore = false;
  s.error = '';
}
const FILTERS = () => [
  ['all', '全部'],
  ['focus', '与我及阻塞'],
  ['mine', '和我有关'],
  ...(isLead() ? [['team', '我的团队']] : []),
  ['help', '需要支持'],
  ['new', '新目标']
];
async function load(ctx, { merge = false } = {}) {
  const token = ++s.token;
  const month = s.month, filter = s.filter;
  s.loadingMore = false;
  try {
    const { items, next } = await getEventHead(`/api/events?limit=30&filter=${filter}&month=${encodeURIComponent(month)}`, {
      anchor: merge && s.loaded ? s.items[0]?.seq || 0 : null,
      current: () => s.active && token === s.token && month === store.month
    });
    if (!s.active || token !== s.token || month !== store.month) return;
    if (merge) {
      const known = new Map(s.items.map(e => [e.seq, e]));
      const at = Date.now();
      for (const e of items) known.set(e.seq, { ...e, fresh: known.has(e.seq) ? known.get(e.seq).fresh : at });
      s.items = [...known.values()].filter(event => eventMatchesMonth(event)).sort((a, b) => b.seq - a.seq);
      if (!s.loaded) s.next = next;
    } else {
      s.items = items;
      s.next = next;
    }
    s.error = '';
    s.loaded = true;
  } catch (error) {
    if (!s.active || token !== s.token || month !== store.month) return;
    s.error = error.message;
    s.loaded = true;
  }
  ctx.refresh();
}
export default {
  title: () => '动态',
  enter(params, ctx) {
    s.active = true;
    s.month = store.month;
    const wanted = params.query?.filter;
    s.filter=FILTERS().some(([k])=>k===wanted)?wanted:'all';
    reset();
    load(ctx);
  },
  leave() {
    s.active = false;
    s.token++;
    clearTimeout(s.timer);
  },
  onStore(kind, params, ctx) {
    if (kind === 'delta' && (store.updatedEvents || []).length) {
      const updates = new Map(store.updatedEvents.map(event => [event.seq, event]));
      s.items = s.items.map(event => updates.get(event.seq) || event);
      clearTimeout(s.timer);
      s.timer = setTimeout(() => load(ctx, {
        merge: true
      }), 250);
    }
    if (kind === 'load') load(ctx);
  },
  render() {
    const items = s.items.filter(event => eventMatchesMonth(event));
    return <Ui as="div" className={"page pulse"}>{"\n      "}<Ui as="header" className={"page-head"}><Ui as="div"><Ui as="h1">{"动态"}</Ui><Ui as="p" className={"lead"}>{"团队进展、阻塞求援与里程碑实时汇聚。可切“与我及阻塞”过滤日常噪音，或为协作者确认贡献。"}</Ui></Ui>{"\n        "}<Ui as="div" className={`live-chip ${store.live}`}><Ui as="i" className={`live-dot ${store.live}`} />{store.live === 'live' ? '实时' : '重连中'}</Ui></Ui>{"\n      "}{assistantCard({
        limit: 5
      })}{"\n      "}<Ui as="div" className={"chips sticky-chips"}>{joinNodes(FILTERS().map(([k, l]) => <Ui as="button" type={"button"} className={`chip-btn${s.filter === k ? ' on' : ''}`} data-act={"pulse-filter"} data-filter={k}>{l}</Ui>), '')}</Ui>{"\n      "}<Ui as="div" className={"feed"} data-key={`feed-${s.month}-${s.filter}`} key={`feed-${s.month}-${s.filter}`}>{!s.loaded ? <Ui as="div" className={"loading"}>{icon('orbit')}{"正在加载动态…"}</Ui> : items.length ? grouped(items) : <Ui as="div" className={"soft-empty"}>{icon('messages-square')}<Ui as="span">{s.error ? `动态加载失败：${s.error}` : s.filter === 'help' ? '所选月份的目标暂时没有求助动态。' : '所选月份的目标还没有相关动态，可以切换筛选或月份查看。'}</Ui></Ui>}</Ui>{"\n      "}{s.next ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"pulse-more"} disabled={!!s.loadingMore}>{icon('chevron-down')}{"看更早的动态"}</Ui> : s.loaded && items.length ? <Ui as="p" className={"muted center small"}>{"没有更早的动态了"}</Ui> : ''}{"\n    "}</Ui>;
  },
  actions: {
    'pulse-filter': (el, e, ctx) => {
      s.filter = el.dataset.filter;
      setPageQuery({filter:s.filter});
      reset();
      ctx.refresh();
      load(ctx);
    },
    'pulse-more': async (el, e, ctx) => {
      if (!s.next || s.loadingMore) return;
      const token = ++s.token, month = s.month, filter = s.filter;
      s.loadingMore = true;
      ctx.refresh();
      try {
        const { items, next } = await get(`/api/events?limit=30&filter=${filter}&month=${encodeURIComponent(month)}&before=${encodeURIComponent(s.next)}`);
        if (!s.active || token !== s.token || month !== store.month) return;
        const known = new Set(s.items.map(x => x.seq));
        s.items = [...s.items, ...items.filter(x => !known.has(x.seq))];
        s.next = next;
        s.error = '';
      } catch (error) {
        if (s.active && token === s.token) s.error = error.message;
      } finally {
        if (s.active && token === s.token) {
          s.loadingMore = false;
          ctx.refresh();
        }
      }
    }
  }
};
