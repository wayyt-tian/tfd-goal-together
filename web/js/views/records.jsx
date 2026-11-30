import { Ui, joinNodes } from "../react-runtime.jsx";
// 我记过的进展：记错了可以撤回，展示周度信心、卡点说明与被确认的协作贡献。
import { get } from "../api.js";
import { store, goal as getGoal, person, canAccessReview } from "../store.js";
import { esc, icon, num, shortDate, relTime } from "../ui.jsx";

const s = {
  month: null, active: false, token: 0, items: [], next: null,
  loaded: false, loadingMore: false, error: ''
};
function reset() {
  s.token++;
  s.items = [];
  s.next = null;
  s.loaded = false;
  s.loadingMore = false;
  s.error = '';
}
async function load(ctx) {
  const token = ++s.token, month = s.month;
  s.loadingMore = false;
  try {
    const { items, next } = await get(`/api/checkins?month=${encodeURIComponent(month)}`);
    if (!s.active || token !== s.token || month !== store.month) return;
    s.items = items;
    s.next = items.length >= 30 ? next : null;
    s.loaded = true;
    s.error = '';
  } catch (error) {
    if (!s.active || token !== s.token || month !== store.month) return;
    s.loaded = true;
    s.error = error.message;
  }
  ctx.refresh();
}
const SIG = {
  ok: ['tone-ok', 'sun', '顺利'],
  watch: ['tone-watch', 'hourglass', '有点担心'],
  help: ['tone-help', 'life-buoy', '需要支持']
};
const CONF = {
  high: ['tone-ok', 'smile', '有把握'],
  medium: ['tone-watch', 'meh', '需盯紧'],
  low: ['tone-help', 'life-buoy', '遇阻碍']
};
export default {
  title: () => '我记过的进展',
  enter(params, ctx) {
    s.active = true;
    s.month = store.month;
    reset();
    load(ctx);
  },
  leave() {
    s.active = false;
    s.token++;
  },
  onStore(kind, params, ctx) {
    if (['records', 'load', 'delta'].includes(kind)) {
      s.month = store.month;
      load(ctx);
    }
  },
  render() {
    const showSnapshot = canAccessReview(store.me.id);
    return <Ui as="div" className={"page records"}>{"\n      "}<Ui as="header" className={"page-head"}><Ui as="div"><Ui as="h1">{"我记过的进展"}</Ui><Ui as="p" className={"lead"}>{"记错了可以撤回：撤回后不再计入进度，但会留下痕迹，随时可以恢复。"}</Ui></Ui>{showSnapshot ? <Ui as="a" className={"btn soft sm"} href={`#/p/${store.me.id}/review`}>{icon('trophy')}{"查看周期成果快照"}</Ui> : null}</Ui>{"\n      "}{!s.loaded ? <Ui as="div" className={"loading"}>{icon('orbit')}{"正在加载…"}</Ui> : s.items.length ? <><Ui as="ul" className={"record-list"}>{joinNodes(s.items.map(r => {
            const conf = r.confidence ? CONF[r.confidence] : null;
            const sig = !conf && r.signal ? SIG[r.signal] : null;
            const badge = conf || sig;
            const g = getGoal(r.goalId);
            return <Ui as="li" className={`record${r.voided ? ' voided' : ''}`} data-key={`rc-${esc(r.id)}`} key={`rc-${esc(r.id)}`}>{"\n          "}<Ui as="div" className={"rc-date"}><Ui as="b">{shortDate(r.date)}</Ui><Ui as="small">{relTime(r.createdAt)}</Ui></Ui>{"\n          "}<Ui as="div" className={"rc-main"}>{g ? <Ui as="a" href={`#/g/${esc(r.goalId)}`}>{esc(r.goalTitle)}</Ui> : <Ui as="span">{esc(r.goalTitle)}</Ui>}{r.archived ? <Ui as="small" className={"muted"}>{"（已归档）"}</Ui> : ''}{"\n            "}<Ui as="p">{r.value !== null ? <><Ui as="b" className={"plus"}>{r.value >= 0 ? '+' : ''}{num(r.value)}</Ui>{" "}{esc(r.unit)}</> : ''}{badge ? <>{" "}<Ui as="span" className={`chip ${badge[0]} sm`}>{icon(badge[1])}{badge[2]}</Ui></> : ''}{r.recognized && !r.voided ? <>{" "}<Ui as="span" className={"chip tone-ok sm"}>{icon('trophy')}{esc(person(r.recognized.by).name)}{" 已确认贡献"}</Ui></> : ''}{r.blocker ? <>{" "}<Ui as="span" className={"rc-note t-help"}>{"卡点："}{esc(r.blocker)}</Ui></> : ''}{r.note ? <>{" "}<Ui as="span" className={"rc-note"}>{esc(r.note)}</Ui></> : ''}</Ui></Ui>{"\n          "}<Ui as="div" className={"rc-act"}>{r.voided ? <><Ui as="span" className={"muted small"}>{"已撤回"}</Ui>{!r.archived ? <Ui as="button" type={"button"} className={"btn ghost sm"} data-act={"void-checkin"} data-id={esc(r.id)} data-restore={"1"}>{icon('undo-2')}{"恢复"}</Ui> : ''}</> : !r.archived ? <Ui as="button" type={"button"} className={"btn ghost sm"} data-act={"void-checkin"} data-id={esc(r.id)}>{icon('rotate-ccw')}{"撤回"}</Ui> : ''}</Ui>{"\n        "}</Ui>;
          }), '')}</Ui>{s.next ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"records-more"} disabled={!!s.loadingMore}>{icon('chevron-down')}{"更早的记录"}</Ui> : ''}</> : <Ui as="div" className={"soft-empty"}>{icon('pencil')}<Ui as="span">{s.error ? `进展加载失败：${s.error}` : '所选月份的目标还没有你记过的进展，可以切换月份查看。'}</Ui></Ui>}{"\n    "}</Ui>;
  },
  actions: {
    'records-more': async (el, e, ctx) => {
      if (!s.next || s.loadingMore) return;
      const token = ++s.token, month = s.month;
      s.loadingMore = true;
      ctx.refresh();
      try {
        const { items, next } = await get(`/api/checkins?month=${encodeURIComponent(month)}&before=${encodeURIComponent(s.next)}`);
        if (!s.active || token !== s.token || month !== store.month) return;
        const known = new Set(s.items.map(item => item.id));
        s.items = [...s.items, ...items.filter(item => !known.has(item.id))];
        s.next = items.length >= 30 ? next : null;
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
export { store };
