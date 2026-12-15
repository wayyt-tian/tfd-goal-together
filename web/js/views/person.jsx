import React, { useEffect, useState } from "react";
import { Ui, joinNodes } from "../react-runtime.jsx";
// 个人主页与受控权限「周期成果快照（Impact Snapshot）」：支持长列表分页、三问自评与上级校准（绝不公开排名）。
import { get, getEventHead } from "../api.js";
import { store, person, teamSet, isAdmin, canAccessReview, eventMatchesMonth, mutate } from "../store.js";
import { esc, icon, avatar, emptyState, num, pct, statusChip, challengeChip, confidenceChip, shortDate, toast } from "../ui.jsx";
import { personSummary, goalCard, byAttention, section, worstChip, lastText } from "./cards.jsx";
import { grouped } from "./feed.jsx";

import { resultsHash } from '../results-link.js';
import { shiftMonth } from '../period.js';

const GOAL_PAGE = 12;
const EVENT_PAGE = 16;

const TIER_LABELS = {
  exceeds: '超出预期',
  meets: '符合预期',
  developing: '待提升'
};
const TIER_TONES = {
  exceeds: 'tone-done',
  meets: 'tone-ok',
  developing: 'tone-watch'
};

let s = freshState(null);
function freshState(id) {
  return {
    id,
    month: store.month,
    active: false,
    events: [],
    nextEvent: null,
    eventsLoaded: false,
    pendingHead: null,
    pendingHistory: null,
    error: '',
    timer: null,
    snapToken: 0,
    snapshot: null,
    snapLoaded: false,
    snapError: '',
    limits: { owned: GOAL_PAGE, joined: GOAL_PAGE, personal: GOAL_PAGE }
  };
}

async function loadEvents(ctx, { older = false, merge = false } = {}) {
  if (older && (!s.nextEvent || s.pendingHistory)) return;
  const state = s;
  const slot = older ? 'pendingHistory' : 'pendingHead';
  const updates = new Map();
  if (!merge && !older) s.pendingHistory = null;
  s[slot] = updates;
  const current = () => s === state && s.active && s[slot] === updates && s.month === store.month;
  const url = `/api/events?person=${s.id}&limit=${EVENT_PAGE}&month=${encodeURIComponent(s.month)}`;
  const anchor = merge && s.eventsLoaded ? s.events[0]?.seq ?? null : null;
  if (older) ctx.refresh();
  try {
    const { items, next } = older
      ? await get(`${url}&before=${encodeURIComponent(s.nextEvent)}`)
      : await getEventHead(url, { anchor, current });
    if (!current()) return;
    const visible = merge || older ? s.events.filter(event => eventMatchesMonth(event)) : [];
    const events = new Map(visible.map(item => [item.seq, item]));
    for (const item of items) events.set(item.seq, updates.get(item.seq) || item);
    s.events = [...events.values()].sort((a, b) => b.seq - a.seq);
    if (anchor === null) s.nextEvent = next;
    s.error = '';
  } catch (error) {
    if (current()) s.error = error.message;
  } finally {
    if (current()) {
      s[slot] = null;
      s.eventsLoaded = true;
      ctx.refresh();
    }
  }
}

async function loadSnapshot(ctx) {
  if (!canAccessReview(s.id)) return;
  const state = s, id = s.id, month = s.month, token = ++s.snapToken;
  try {
    const data = await get(`/api/reviews/${id}?month=${encodeURIComponent(month)}`);
    if (s !== state || !s.active || token !== s.snapToken || month !== store.month) return;
    s.snapshot = data;
    s.snapLoaded = true;
    s.snapError = '';
  } catch (error) {
    if (s !== state || !s.active || token !== s.snapToken || month !== store.month) return;
    s.snapError = error.message;
    s.snapLoaded = true;
  }
  ctx.refresh();
}

function ImpactSnapshotView({ userId, snapshot, onSaved }) {
  const rev = snapshot.review || {};
  const m = snapshot.summary?.metrics || {};
  const [selfBreakthrough, setSelfBreakthrough] = useState(rev.selfBreakthrough || '');
  const [selfCollaboration, setSelfCollaboration] = useState(rev.selfCollaboration || '');
  const [selfNext, setSelfNext] = useState(rev.selfNext || '');
  const [calibrationTier, setCalibrationTier] = useState(rev.calibrationTier || '');
  const [reviewerComment, setReviewerComment] = useState(rev.reviewerComment || '');
  const [dirtySelf, setDirtySelf] = useState(false), [dirtyCal, setDirtyCal] = useState(false);
  const [selfVersion, setSelfVersion] = useState(rev.version || 0), [calVersion, setCalVersion] = useState(rev.version || 0);
  const [conflict, setConflict] = useState(null);
  const [savingSelf, setSavingSelf] = useState(false);
  const [savingCal, setSavingCal] = useState(false);

  useEffect(() => {
    if (!dirtySelf) {
      setSelfBreakthrough(rev.selfBreakthrough || '');
      setSelfCollaboration(rev.selfCollaboration || '');
      setSelfNext(rev.selfNext || '');
      setSelfVersion(rev.version || 0);
    }
    if (!dirtyCal) {
      setCalibrationTier(rev.calibrationTier || '');
      setReviewerComment(rev.reviewerComment || '');
      setCalVersion(rev.version || 0);
    }
  }, [snapshot.period, rev.version, dirtySelf, dirtyCal]);

  async function saveFailed(error, group) {
    if (error.status === 409) {
      setConflict(group);
      try { onSaved(await get(`/api/reviews/${userId}?month=${encodeURIComponent(snapshot.period)}`)); }
      catch { /* 已有草稿保留，下一次收到同步时仍可载入最新版本。 */ }
      toast('该周期内容已更新，你的草稿已保留。请核对最新内容后继续。', 'error');
    } else toast(error.message, 'error');
  }
  function conflictMessage(group) {
    if (conflict !== group) return null;
    const newest = group === 'self' ? [rev.selfBreakthrough, rev.selfCollaboration, rev.selfNext].filter(Boolean).join('；') : rev.reviewerComment || TIER_LABELS[rev.calibrationTier] || '尚未填写';
    return <div className="impact-conflict" role="alert" data-review-conflict={group}>
      <p>本周期内容已更新，当前草稿已保留。最新保存内容：{newest || '尚未填写'}</p>
      <div className="row-btns">
        <button type="button" className="btn soft sm" data-keep-review-draft="" onClick={() => { group === 'self' ? setSelfVersion(rev.version || 0) : setCalVersion(rev.version || 0); setConflict(null); }}>保留草稿，继续编辑</button>
        <button type="button" className="btn ghost sm" data-load-review-latest="" onClick={() => { group === 'self' ? setDirtySelf(false) : setDirtyCal(false); setConflict(null); }}>载入最新内容（替换草稿）</button>
      </div>
    </div>;
  }

  async function submitSelf(event) {
    event.preventDefault();
    if (savingSelf) return;
    setSavingSelf(true);
    try {
      const updated = await mutate('PUT', `/api/reviews/${userId}`, {
        period: snapshot.period,
        selfBreakthrough,
        selfCollaboration,
        selfNext,
        version: selfVersion
      });
      setDirtySelf(false); setSelfVersion(updated.review.version); setConflict(null);
      toast('本周期三问自评已保存');
      onSaved(updated);
    } catch (err) {
      await saveFailed(err, 'self');
    } finally {
      setSavingSelf(false);
    }
  }

  async function submitCalibration(event) {
    event.preventDefault();
    if (savingCal) return;
    setSavingCal(true);
    try {
      const updated = await mutate('PUT', `/api/reviews/${userId}`, {
        period: snapshot.period,
        calibrationTier,
        reviewerComment,
        version: calVersion
      });
      setDirtyCal(false); setCalVersion(updated.review.version); setConflict(null);
      toast('上级校准反馈已保存');
      onSaved(updated);
    } catch (err) {
      await saveFailed(err, 'calibration');
    } finally {
      setSavingCal(false);
    }
  }

  const renderGoalLine = g => <div className="impact-goal-row" key={g.id}>
    <div className="igr-main">
      <a href={`#/g/${encodeURIComponent(g.id)}`} className="glink">{g.title}</a>
      {g.challengeLevel === 'stretch' ? challengeChip(g, { small: true }) : null}
      {g.alignMode === 'driver' && g.kind === 'measure' ? <span className="chip tone-new sm">{icon('compass')}支撑指标</span> : null}
      {statusChip({ status: g.status }, { small: true })}
      {confidenceChip({ status: g.status, confidence: g.confidence }, { small: true })}
      {g.guardrail ? <small className="muted">护栏：{g.guardrail}</small> : null}
    </div>
    <div className="igr-num">
      {g.kind === 'measure' && g.target > 0 ? <><b>{num(g.value)}</b> <small>/ {num(g.target)} {g.unit} · {pct(g.completion)}</small></> : <b>{g.completion !== null ? pct(g.completion) : '—'}</b>}
    </div>
  </div>;

  return <div className="impact-wrap" data-impact-snapshot="">
    <p className="scope-note impact-privacy">
      {icon('lock')}
      <span>受控权限「周期成果快照」（{snapshot.period}）：仅本人、汇报线上级、所辖部门负责人和公司负责人可见，聚焦客观事实与成长校准，绝不生成全员排行榜。</span>
    </p>

    <div className="impact-metrics">
      <div className="stat-tile tone-ok">
        <b>{m.committedAvgCompletion !== null && m.committedAvgCompletion !== undefined ? pct(m.committedAvgCompletion) : '—'}</b>
        <span>底线承诺平均完成度（{m.committedCount || 0} 项）</span>
      </div>
      <div className="stat-tile tone-brand">
        <b>{m.stretchAvgCompletion !== null && m.stretchAvgCompletion !== undefined ? pct(m.stretchAvgCompletion) : '—'}</b>
        <span>挑战突破平均进展（{m.stretchCount || 0} 项）</span>
      </div>
      <div className="stat-tile tone-new">
        <b>{m.collabGoalCount || 0}</b>
        <span>跨团队协作目标（共记 {m.checkinCount || 0} 笔进展）</span>
      </div>
      <div className="stat-tile tone-help">
        <b>{m.recognizedCount || 0}</b>
        <span>被负责人确认的协作贡献</span>
      </div>
    </div>

    <div className="impact-grid">
      <section className="card impact-card">
        <h3>{icon('flag')}底线承诺目标 <small>{snapshot.summary.committedGoals.length}</small></h3>
        <p className="muted small">团队稳健运转的基本盘承诺，按期保质交付。</p>
        {snapshot.summary.committedGoals.length ? <div className="impact-list">{snapshot.summary.committedGoals.map(renderGoalLine)}</div> : <p className="muted small pad">本周期暂无负责的底线承诺公司目标。</p>}
      </section>

      <section className="card impact-card">
        <h3>{icon('zap')}挑战突破目标 <small>{snapshot.summary.stretchGoals.length}</small></h3>
        <p className="muted small">鼓励高人才密度团队敢立高目标，达成 70% 以上即视为高价值突破。</p>
        {snapshot.summary.stretchGoals.length ? <div className="impact-list">{snapshot.summary.stretchGoals.map(renderGoalLine)}</div> : <p className="muted small pad">本周期暂未设置挑战突破目标。</p>}
      </section>
    </div>

    <section className="card impact-card">
      <h3>{icon('hand-heart')}跨团队协作与被确认贡献 <small>{snapshot.summary.collaborations.length}</small></h3>
      {snapshot.summary.collaborations.length ? <div className="impact-list">
        {snapshot.summary.collaborations.map(c => <div className="impact-goal-row" key={c.id}>
          <div className="igr-main">
            <a href={`#/g/${encodeURIComponent(c.id)}`} className="glink">{c.title}</a>
            <small className="muted">负责人：{c.ownerName}</small>
            {c.recognizedCount ? <span className="chip tone-ok sm">{icon('trophy')}已确认 {c.recognizedCount} 次贡献</span> : null}
          </div>
          <div className="igr-num">
            <b>{c.checkins} 笔</b>
            {c.contributedValue !== null && c.contributedValue > 0 ? <small>累计 +{num(c.contributedValue)} {c.unit}</small> : null}
          </div>
        </div>)}
      </div> : <p className="muted small">本周期暂无作为协作者参与的目标。</p>}
      {snapshot.summary.recognitions.length ? <div className="impact-rec-list">
        {snapshot.summary.recognitions.map(r => <div className="impact-rec-item" key={r.checkinId}>
          {icon('trophy')}
          <span><b>{r.recognizedByName}</b> 确认了在「{r.goalTitle}」的协作交付（{shortDate(r.date)}{r.value !== null ? ` · +${num(r.value)} ${r.unit}` : ''}）{r.checkinNote ? `：${r.checkinNote}` : ''}</span>
        </div>)}
      </div> : null}
    </section>

    <div className="impact-grid">
      <section className="card impact-card">
        <h3>{icon('pencil')}周期三问自评</h3>
        {snapshot.perms.selfEdit ? <form className="impact-form" data-self-review-form="" onSubmit={submitSelf}>
          <label className="field">
            <span>1. 本周期最具代表性的业务成果或突破是什么？</span>
            <textarea name="selfBreakthrough" rows={3} maxLength={600} placeholder="结合上面的底线承诺与挑战突破事实简要总结…" value={selfBreakthrough} onChange={e => { setDirtySelf(true); setSelfBreakthrough(e.target.value); }} disabled={savingSelf} />
          </label>
          <label className="field">
            <span>2. 在跨部门协同中，你提供了哪些关键支持或复用了什么方法？</span>
            <textarea name="selfCollaboration" rows={2} maxLength={600} placeholder="填写你协助上游/平级团队解决卡点的实例…" value={selfCollaboration} onChange={e => { setDirtySelf(true); setSelfCollaboration(e.target.value); }} disabled={savingSelf} />
          </label>
          <label className="field">
            <span>3. 下周期最想迭代的短板或需要的团队资源是什么？</span>
            <textarea name="selfNext" rows={2} maxLength={600} placeholder="明确下一步改进方向与所需支持…" value={selfNext} onChange={e => { setDirtySelf(true); setSelfNext(e.target.value); }} disabled={savingSelf} />
          </label>
          <div className="row-btns">
            <button type="submit" className="btn primary sm" data-save-self-review="" disabled={savingSelf || conflict === 'self'}>{icon('check')}{savingSelf ? '保存中…' : '保存自评'}</button>
            {rev.selfSubmittedAt ? <small className="muted">最近保存：{rev.selfSubmittedAt.replace('T', ' ').slice(0, 16)}</small> : null}
          </div>
          {conflictMessage('self')}
        </form> : rev.selfBreakthrough || rev.selfCollaboration || rev.selfNext ? <div className="impact-readonly">
          <div><b>1. 代表性成果与突破</b><p>{rev.selfBreakthrough || '未填写'}</p></div>
          <div><b>2. 跨团队协同贡献</b><p>{rev.selfCollaboration || '未填写'}</p></div>
          <div><b>3. 下周期迭代与所需支持</b><p>{rev.selfNext || '未填写'}</p></div>
        </div> : <p className="muted small">成员尚未提交本周期三问自评。</p>}
      </section>

      <section className="card impact-card">
        <h3>{icon('compass')}上级校准与辅导反馈</h3>
        {snapshot.perms.calibrate ? <form className="impact-form" data-calibration-form="" onSubmit={submitCalibration}>
          <div className="field">
            <span>综合评估档位（结合目标难度、护栏守住情况与协同贡献）</span>
            <div className="chips" role="group" aria-label="校准档位">
              {[['exceeds', '超出预期'], ['meets', '符合预期'], ['developing', '待提升']].map(([k, label]) => <button key={k} type="button" data-tier={k} className={`chip-btn${calibrationTier === k ? ' on' : ''}`} aria-pressed={calibrationTier === k} disabled={savingCal} onClick={() => { setDirtyCal(true); setCalibrationTier(cur => cur === k ? '' : k); }}>
                {label}
              </button>)}
            </div>
          </div>
          <label className="field">
            <span>上级校准说明与辅导建议</span>
            <textarea name="reviewerComment" rows={4} maxLength={600} placeholder="肯定业务突破与协作贡献，指出下阶段具体成长建议…" value={reviewerComment} onChange={e => { setDirtyCal(true); setReviewerComment(e.target.value); }} disabled={savingCal} />
          </label>
          <div className="row-btns">
            <button type="submit" className="btn primary sm" data-save-calibration="" disabled={savingCal || conflict === 'calibration'}>{icon('check')}{savingCal ? '保存中…' : '保存校准反馈'}</button>
            {rev.reviewerName ? <small className="muted">最近校准：{rev.reviewerName}</small> : null}
          </div>
          {conflictMessage('calibration')}
        </form> : rev.calibrationTier || rev.reviewerComment ? <div className="impact-readonly">
          {rev.calibrationTier ? <div><b>综合评估档位</b><p><span className={`chip ${TIER_TONES[rev.calibrationTier] || 'tone-info'} sm`}>{TIER_LABELS[rev.calibrationTier] || rev.calibrationTier}</span>{rev.reviewerName ? <small className="muted"> · 校准人：{rev.reviewerName}</small> : null}</p></div> : null}
          <div><b>辅导建议与评语</b><p>{rev.reviewerComment || '暂无文字评语'}</p></div>
        </div> : <p className="muted small">汇报线上级尚未填写本周期校准反馈。</p>}
      </section>
    </div>
  </div>;
}

const isPersonalRoot = g => g.scope === 'personal' && !g.parentId;
function pagedGoals(secKey, list, cardOptions) {
  const limit = s.limits[secKey] || GOAL_PAGE;
  const shown = list.slice(0, limit);
  return <>
    <Ui as="div" className={"grid"}>{joinNodes(shown.map(g => goalCard(g, cardOptions)), '')}</Ui>
    {list.length > limit ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"person-more"} data-sec={secKey}>{icon('chevron-down')}{"再显示 "}{Math.min(GOAL_PAGE, list.length - limit)}{" 个（共 "}{list.length}{" 个）"}</Ui> : null}
  </>;
}

export default {
  title: params => {
    const base = params.id === store.me.id ? '我的主页' : person(params.id).name;
    return params.tab === 'review' ? `${base} · 周期成果快照` : base;
  },
  enter(params, ctx) {
    const samePersonMonth = s.active && s.id === params.id && s.month === store.month;
    clearTimeout(s.timer);
    if (!samePersonMonth) {
      s.active = false;
      s.snapToken++;
      s = freshState(params.id);
      s.active = true;
      loadEvents(ctx);
    } else {
      s.active = true;
    }
    if (params.tab === 'review' && (!samePersonMonth || !s.snapLoaded)) {
      loadSnapshot(ctx);
    }
  },
  leave() {
    s.active = false;
    s.snapToken++;
    clearTimeout(s.timer);
  },
  onStore(kind, params, ctx) {
    if (kind === 'delta' && params.tab === 'review' && ((store.removedGoalIds || []).length || (store.reviewUpdates || []).some(update => update.userId === Number(s.id) && update.period === s.month))) loadSnapshot(ctx);
    if (kind === 'delta' && (store.updatedEvents || []).length) {
      const updates = new Map(store.updatedEvents.map(event => [event.seq, event]));
      for (const pending of [s.pendingHead, s.pendingHistory]) {
        if (pending) for (const [seq, event] of updates) pending.set(seq, event);
      }
      s.events = s.events.map(event => updates.get(event.seq) || event);
      clearTimeout(s.timer);
      s.timer = setTimeout(() => {
        loadEvents(ctx, { merge: true });
        if (params.tab === 'review') loadSnapshot(ctx);
      }, 500);
    }
    if (kind === 'load') {
      clearTimeout(s.timer);
      s.month = store.month;
      s.limits = { owned: GOAL_PAGE, joined: GOAL_PAGE, personal: GOAL_PAGE };
      s.snapLoaded = false;
      loadEvents(ctx);
      if (params.tab === 'review') loadSnapshot(ctx);
    }
  },
  render(params, ctx) {
    const p = store.people.get(params.id);
    if (!p) return <Ui as="div" className={"page"}>{emptyState({
        image: 'ip-think',
        title: '找不到这位同事',
        action: <Ui as="a" className={"btn primary"} href={"#/"}>{"回到我的"}</Ui>
      })}</Ui>;
    const events = s.events.filter(event => eventMatchesMonth(event));
    const sum = personSummary(p.id);
    const owned = sum.owned.filter(g => !isPersonalRoot(g)).sort(byAttention);
    const joined = sum.joined.filter(g => !isPersonalRoot(g)).sort(byAttention);
    const personal = sum.linked.filter(isPersonalRoot).sort(byAttention);
    const manager = p.managerId ? person(p.managerId) : null;
    const reports = [...store.people.values()].filter(x => x.active && x.managerId === p.id);
    const self = p.id === store.me.id;
    const allowReview = canAccessReview(p.id);
    const tab = params.tab === 'review' ? 'review' : 'goals';
    const limited = !self && !isAdmin() && !teamSet().has(p.id);

    return <Ui as="div" className={"page person-page"}>{"\n      "}<Ui as="section" className={"person-head"} data-key={`ph-${p.id}`} key={`ph-${p.id}`}>{"\n        "}{avatar(p.id, 'xl')}{"\n        "}<Ui as="div" className={"ph-main"}><Ui as="h1">{esc(p.name)}{p.active ? '' : <Ui as="small" className={"muted"}>{"（已离职）"}</Ui>}</Ui>{"\n          "}<Ui as="p" className={"muted"}>{esc(p.title || '成员')}{" · "}{esc(p.dept)}</Ui>{"\n          "}<Ui as="div" className={"ph-rel"}>{manager ? <Ui as="a" href={`#/p/${manager.id}`}>{icon('corner-down-right')}{"汇报给 "}{avatar(manager.id, 'xs')}{esc(manager.name)}</Ui> : ''}{reports.length ? <Ui as="span">{icon('users')}{reports.length}{" 位直属成员"}</Ui> : ''}</Ui></Ui>{"\n        "}<Ui as="div" className={"ph-state"}>{worstChip(sum)}<Ui as="small" className={"muted"}>{lastText(sum.last, sum)}</Ui></Ui>{"\n      "}</Ui>{"\n      "}{allowReview ? <Ui as="nav" className="tabs personal-tabs" aria-label="个人主页视图">
        <Ui as="a" href={`#/p/${p.id}`} className={tab !== 'review' ? 'on' : ''}>{icon('target')}{"目标与动态"}</Ui>
        <Ui as="a" href={`#/p/${p.id}/review`} className={tab === 'review' ? 'on' : ''} data-review-tab={""}>{icon('trophy')}{"周期成果快照"}</Ui>
        <a href={resultsHash(p.id, {from: shiftMonth(store.month,-2) || '0001-01', to: store.month})} data-results-tab="">{icon('trending-up')}跨周期成果</a>
      </Ui> : null}{"\n      "}{tab === 'review' ? (!allowReview ? <Ui as="div" className={"soft-empty"}>{icon('lock')}<Ui as="span">{"周期成果快照仅本人、汇报线上级、所辖部门负责人和公司负责人可见，不公开展示。"}</Ui><Ui as="a" className={"btn soft sm"} href={`#/p/${p.id}`}>{"查看目标与动态"}</Ui></Ui> : !s.snapLoaded ? <Ui as="div" className={"loading"}>{icon('orbit')}{"正在汇总周期成果快照…"}</Ui> : s.snapError || !s.snapshot ? <Ui as="div" className={"soft-empty"}>{icon('info')}<Ui as="span">{s.snapError || '暂时无法读取周期成果快照。'}</Ui></Ui> : <ImpactSnapshotView key={`${p.id}:${store.month}`} userId={p.id} snapshot={s.snapshot} onSaved={next => { s.snapshot = next; ctx.refresh(); }} />) : <>
        {limited ? <Ui as="p" className={"scope-note"}>{icon('eye')}{"你只能看到和你相关的目标路径上的内容。"}</Ui> : ''}
        <Ui as="div" className={"mini-stats"}>{"\n        "}<Ui as="span"><Ui as="b">{owned.length}</Ui>{"负责"}</Ui><Ui as="span"><Ui as="b">{joined.length}</Ui>{"参与"}</Ui><Ui as="span"><Ui as="b">{personal.length}</Ui>{"自主"}</Ui>{"\n        "}<Ui as="span" className={"t-risk"}><Ui as="b">{sum.risk}</Ui>{"落后"}</Ui><Ui as="span" className={"t-help"}><Ui as="b">{sum.help}</Ui>{"需要支持"}</Ui><Ui as="span" className={"t-done"}><Ui as="b">{sum.done}</Ui>{"已达成"}</Ui>{"\n      "}</Ui>
        {section(self ? '我负责的' : 'TA 负责的', owned.length, owned.length ? pagedGoals('owned', owned, { quick: self }) : <Ui as="div" className={"soft-empty"}>{icon('target')}<Ui as="span">{"所选月份暂无你能看到的负责目标。"}</Ui></Ui>, {
          id: 'p-owned'
        })}
        {joined.length ? section(self ? '我参与的' : 'TA 参与的', joined.length, pagedGoals('joined', joined, { quick: self, showOwner: true }), {
          id: 'p-joined'
        }) : ''}
        {personal.length ? section('自主目标', personal.length, pagedGoals('personal', personal, { quick: self }), {
          id: 'p-personal'
        }) : ''}
        {reports.length ? section('直属成员', reports.length, <Ui as="div" className={"person-list"}>{joinNodes(reports.map(r => {
            const rs = personSummary(r.id);
            return <Ui as="a" className={"team-row"} href={`#/p/${r.id}`} data-key={`rp-${r.id}`} key={`rp-${r.id}`}>{avatar(r.id, 'md')}<Ui as="span" className={"tr-name"}><Ui as="b">{esc(r.name)}</Ui><Ui as="small">{esc(r.title || r.dept)}</Ui></Ui><Ui as="span" className={"tr-state"}>{worstChip(rs)}<Ui as="small" className={"muted"}>{lastText(rs.last, rs)}</Ui></Ui>{icon('chevron-right', 'chev')}</Ui>;
          }), '')}</Ui>, {
          id: 'p-reports'
        }) : ''}
        {section('最近动态', null, s.eventsLoaded ? events.length ? <>{grouped(events)}{s.nextEvent ? <Ui as="button" type={"button"} className={"btn ghost more-btn"} data-act={"person-events-more"} disabled={!!s.pendingHistory}>{icon('chevron-down')}{"看更早的动态"}</Ui> : null}</> : <Ui as="div" className={"soft-empty"}>{icon('messages-square')}<Ui as="span">{s.error ? `动态加载失败：${s.error}` : '所选月份的目标还没有相关动态。'}</Ui></Ui> : <Ui as="div" className={"loading"}>{icon('orbit')}{"正在加载…"}</Ui>, {
          id: 'p-feed'
        })}
      </>}
    </Ui>;
  },
  actions: {
    'person-more': (el, e, ctx) => {
      const sec = el.dataset.sec;
      if (sec && s.limits[sec]) {
        s.limits[sec] += GOAL_PAGE;
        ctx.refresh();
      }
    },
    'person-events-more': (el, e, ctx) => loadEvents(ctx, { older: true })
  }
};
