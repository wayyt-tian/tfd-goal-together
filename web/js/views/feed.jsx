import React from "react";
import { Ui, joinNodes } from "../react-runtime.jsx";
// 动态：把每一条变化翻译成清晰可读的记录，展示信心、阻塞求援与协作贡献确认。
import { get } from "../api.js";
import { MentionText, EventFeedback, CommentActions, RecognitionControl } from "../mentions.jsx";
import { store, goal as getGoal, person, ancestors, eventMatchesMonth } from "../store.js";
import { esc, icon, avatar, num, pct, relTime, dayLabel, localDate, avatarStack, shortDate } from "../ui.jsx";

let seedToken = 0;
let seededMonth = null;
export async function feedSeed() {
  const month = store.month;
  const token = ++seedToken;
  if (seededMonth !== month) {
    store.feed = [];
    store.feedSeeded = false;
    seededMonth = month;
  }
  try {
    const { items } = await get(`/api/events?limit=60&month=${encodeURIComponent(month)}`);
    if (token !== seedToken || store.month !== month) return;
    const known = new Set(store.feed.map(e => e.seq));
    store.feed = [...store.feed, ...items.filter(e => !known.has(e.seq))].sort((a, b) => b.seq - a.seq).slice(0, 300);
    store.feedSeeded = true;
  } catch {/* 动态稍后会随实时更新补上 */}
}
const goalLink = (e, text) => e.goalId && getGoal(e.goalId) ? <Ui as="a" href={`#/g/${esc(e.goalId)}`} className={"glink"}>{text}</Ui> : <Ui as="span" className={"glink gone"}>{text}</Ui>;
function fieldName(key) {
  return {
    parentId: '所属路径',
    scope: '目标范围',
    title: '名称',
    target: '目标值',
    unit: '单位',
    alignMode: '计入方式',
    guardrail: '护栏要求',
    challengeLevel: '目标属性',
    startDate: '开始日期',
    endDate: '结束日期',
    ownerId: '负责人',
    kind: '类型',
    alignId: '挂靠',
    memberIds: '协作者'
  }[key] || key;
}
function changeText(key, [from, to], unit, data) {
  if (key === 'parentId') {
    const fromTitle = data?.fromParentTitle || (from ? getGoal(from)?.title : '');
    const toTitle = data?.toParentTitle || (to ? getGoal(to)?.title : '');
    if (from && to) return <>{"所属路径从「"}{esc(fromTitle || '原上级')}{"」移入「"}<Ui as="b">{esc(toTitle || '新上级')}</Ui>{"」下"}</>;
    if (!from && to) return <>{"归入「"}<Ui as="b">{esc(toTitle || '上级目标')}</Ui>{"」下"}</>;
    return data?.scope === 'company' ? '提为公司顶层目标' : '转为独立自主目标';
  }
  if (key === 'scope') return `范围改为「${to === 'company' ? '公司目标' : '自主目标'}」`;
  if (key === 'target') return <>{"目标值 "}{num(from)}{" → "}<Ui as="b">{num(to)}</Ui>{" "}{esc(unit || '')}</>;
  if (key === 'ownerId') return <>{"负责人 "}{esc(person(from).name)}{" → "}<Ui as="b">{esc(person(to).name)}</Ui></>;
  if (key === 'challengeLevel') return `目标属性改为「${to === 'stretch' ? '挑战突破' : '底线承诺'}」`;
  if (key === 'alignMode') return `计入方式改为「${to === 'driver' ? '支撑指标（不累加）' : '计入上级总额'}」`;
  if (key === 'guardrail') return to ? `更新护栏要求「${esc(to)}」` : '清除了护栏要求';
  if (key === 'memberIds') {
    const added = to.filter(id => !from.includes(id)),
      removed = from.filter(id => !to.includes(id));
    return joinNodes([added.length ? <>{"邀请了 "}{joinNodes(added.map(id => esc(person(id).name)), '、')}</> : '', removed.length ? <>{"移除了 "}{joinNodes(removed.map(id => esc(person(id).name)), '、')}</> : ''].filter(Boolean), '，') || '调整了协作者';
  }
  if (key === 'endDate' || key === 'startDate') return `${fieldName(key)}改为 ${shortDate(to)}`;
  if (key === 'title') return `改名为「${esc(to)}」`;
  if (key === 'alignId') return to ? `挂靠到「${esc(getGoal(to)?.title || '组织目标')}」` : '取消了挂靠';
  return `调整了${fieldName(key)}`;
}

// 返回 { text, extra, tone, icon }
export function describe(e) {
  const d = e.data || {};
  const actor = <Ui as="b">{esc(person(e.actorId).name)}</Ui>;
  const title = goalLink(e, `「${esc(d.title || getGoal(e.goalId)?.title || '目标')}」`);
  switch (e.type) {
    case 'checkin.created':
      {
        if (d.comment) return {
          icon: d.voided ? 'rotate-ccw' : 'message-circle',
          tone: d.voided ? 'quiet' : 'talk',
          text: <>{actor}{" 在 "}{title}{d.voided ? ' 撤回了一条评论' : ' 说'}</>,
          quote: d.voided ? '' : d.note,
          voided: d.voided
        };
        const parts = [];
        if (d.value !== null && d.value !== undefined) parts.push(<><Ui as="b" className={"plus"}>{d.value >= 0 ? '+' : ''}{num(d.value)}</Ui>{" "}{esc(d.unit || '')}</>);
        const tail = d.completion !== null && d.completion !== undefined && d.value !== null ? `累计 ${num(d.total)} / ${num(d.target)}，完成 ${pct(d.completion)}` : '';
        const sig = d.signal === 'help' || d.confidence === 'low' || d.blocker ? 'help' : d.signal === 'watch' || d.confidence === 'medium' ? 'watch' : d.signal === 'ok' || d.confidence === 'high' ? 'ok' : null;
        return {
          icon: sig === 'help' ? 'life-buoy' : 'trending-up',
          tone: d.voided ? 'muted' : sig === 'help' ? 'help' : sig === 'watch' ? 'watch' : 'progress',
          text: <>{actor}{" "}{parts.length ? <>{"给 "}{title}{" 记了 "}{joinNodes(parts, '')}</> : <>{"更新了 "}{title}{" 的信心与状态"}</>}</>,
          sub: tail,
          quote: d.note,
          signal: sig,
          confidence: d.confidence || null,
          blocker: d.blocker || '',
          askUserId: d.askUserId || null,
          voided: d.voided
        };
      }
    case 'goal.created':
      {
        const owners = d.ownerIds || [];
        const owner = owners[0];
        const where = d.parentTitle ? `，挂在「${esc(d.parentTitle)}」下面` : d.scope === 'personal' ? '（自主目标）' : d.scope === 'company' ? '（公司目标）' : '';
        return {
          icon: 'sparkles',
          tone: 'new',
          text: <>{actor}{d.reused ? ' 创建了新一期计划 ' : ' 新建了 '}{title}{where}
            {d.myPlanIds?.map(getGoal).filter(g => g && g.id !== e.goalId && (g.ownerId === store.me.id || g.memberIds.includes(store.me.id))).map(g => <a key={g.id} className="plan-assignment" href={'#/g/' + encodeURIComponent(g.id) + '?month=' + g.startDate.slice(0,7)}>{g.ownerId === store.me.id ? '我负责' : '我协作'} · {g.title}{icon('chevron-right')}</a>)}
          </>,
          sub: joinNodes([
            d.kind === 'measure' && d.target !== null ? `目标 ${num(d.target)} ${esc(d.unit || '')}` : d.kind === 'action' ? '做完就行' : '',
            d.alignMode === 'driver' && d.kind === 'measure' ? '支撑指标' : '',
            d.challengeLevel === 'stretch' ? '挑战突破' : '',
            owner && owner !== e.actorId ? `由 ${esc(person(owner).name)} 负责` : ''
          ].filter(Boolean), ' · '),
          people: owners
        };
      }
    case 'goal.split':
      return {
        icon: 'git-fork',
        tone: 'new',
        text: <>{actor}{" 把 "}{title}{" 拆给了 "}{d.count}{" 位成员"}</>,
        sub: d.total ? `共 ${num(d.total)} ${esc(d.unit || '')}` : '',
        people: d.ownerIds || []
      };
    case 'goal.updated':
      {
        const changes = Object.entries(d.changes || {}).slice(0, 3).map(([k, v]) => changeText(k, v, d.unit, d));
        return {
          icon: d.changes?.parentId ? 'folder-tree' : 'square-pen',
          tone: 'quiet',
          text: <>{actor}{" 调整了 "}{title}</>,
          sub: joinNodes(changes, '；')
        };
      }
    case 'goal.done':
      return {
        icon: 'circle-check',
        tone: 'done',
        text: <>{actor}{" 完成了 "}{title}</>,
        quote: d.note
      };
    case 'goal.achieved':
      return {
        icon: 'party-popper',
        tone: 'done',
        text: <>{title}{" 达成啦！"}</>,
        sub: <>{"累计 "}{num(d.total)}{" / "}{num(d.target)}{" "}{esc(d.unit || '')}{d.via ? `，最后一笔来自「${esc(d.via)}」` : ''}{" · "}{actor}{" 记下了这一笔"}</>,
        big: true
      };
    case 'goal.reopened':
      return {
        icon: 'rotate-ccw',
        tone: 'quiet',
        text: <>{actor}{" 重新打开了 "}{title}</>
      };
    case 'goal.archived':
      return {
        icon: 'archive',
        tone: 'quiet',
        text: <>{actor}{" 归档了 "}{title}{d.count > 1 ? `（含 ${d.count - 1} 项拆解）` : ''}</>
      };
    case 'goal.restored':
      return {
        icon: 'undo-2',
        tone: 'quiet',
        text: <>{actor}{" 恢复了 "}{title}</>
      };
    case 'member.joined':
      return {
        icon: 'hand-heart',
        tone: 'new',
        text: <>{actor}{" 加入了 "}{title}{" 的协作"}</>
      };
    default:
      return {
        icon: 'dot',
        tone: 'quiet',
        text: <>{actor}{" 更新了 "}{title}</>
      };
  }
}
function pathOf(goalId) {
  const g = getGoal(goalId);
  if (!g) return '';
  const chain = ancestors(g);
  if (!chain.length) return g.scope === 'personal' ? '自主目标' : '';
  const root = chain[0];
  return chain.length > 1 ? `${esc(root.title)} › … › ${esc(chain[chain.length - 1].title)}` : esc(root.title);
}
export function eventItem(e, {
  compact = false,
  showPath = true,
  canComment = true,
  targeted = false
} = {}) {
  const info = describe(e);
  const fresh = e.fresh && Date.now() - e.fresh < 8000;
  const path = showPath ? pathOf(e.goalId) : '';
  const cs = store.cheers.get(e.seq);
  const cheers = cs?.count ?? e.cheers,
    cheered = cs?.cheered ?? e.cheered;
  return <Ui as="li" className={`ev tone-${info.tone}${fresh ? ' fresh' : ''}${info.big ? ' big' : ''}${info.voided ? ' voided' : ''}${info.voided && e.data?.comment ? ' comment-withdrawn' : ''}`} data-key={`ev-${e.seq}`} key={`ev-${e.seq}`} data-event-seq={e.seq} data-targeted={targeted}>{"\n    "}<Ui as="div" className={"ev-av"}>{avatar(e.actorId, 'sm')}<Ui as="i" className={"ev-ic"}>{icon(info.icon)}</Ui></Ui>{"\n    "}<Ui as="div" className={"ev-body"}>{"\n      "}<Ui as="p" className={"ev-text"}>{info.text}{info.voided && !e.data?.comment ? <>{" "}<Ui as="small" className={"muted"}>{"（已撤回）"}</Ui></> : ''}</Ui>{"\n      "}{info.sub ? <Ui as="p" className={"ev-sub"}>{info.sub}</Ui> : ''}{e.data?.replyTo ? <p className="ev-reply-source">回复了 <a href={`#/g/${encodeURIComponent(e.goalId)}/feed?event=${e.data.replyTo}&month=${store.month}`}>一条评论</a></p> : null}{"\n      "}{info.quote ? <Ui as="blockquote"><MentionText note={info.quote} mentions={e.data?.mentions} /></Ui> : ''}{"\n      "}{info.blocker && !info.voided ? <Ui as="p" className={"ev-blocker"}><Ui as="span" className={"chip tone-help sm"}>{icon('life-buoy')}{"遇阻碍"}</Ui><Ui as="span">{esc(info.blocker)}{info.askUserId ? ` · 求助 ${esc(person(info.askUserId).name)}` : ''}</Ui></Ui> : info.signal === 'help' ? <Ui as="span" className={"chip tone-help sm"}>{icon('life-buoy')}{"需要支持"}</Ui> : info.signal === 'watch' ? <Ui as="span" className={"chip tone-watch sm"}>{icon('hourglass')}{info.confidence === 'medium' ? '需盯紧' : '有点担心'}</Ui> : info.confidence === 'high' ? <Ui as="span" className={"chip tone-ok sm"}>{icon('smile')}{"有把握"}</Ui> : ''}{"\n      "}{info.people?.length > 1 ? <Ui as="div" className={"ev-people"}>{avatarStack(info.people, 6)}</Ui> : ''}{"\n      "}<Ui as="div" className={"ev-meta"}><Ui as="time" datetime={esc(e.at)} title={esc(e.at.replace('T', ' ').slice(0, 16))}>{relTime(e.at)}</Ui>{path && !compact ? <Ui as="span" className={"ev-path"}>{path}</Ui> : ''}{e.data?.simulated ? <Ui as="span" className={"sim"}>{"演示"}</Ui> : ''}{"\n        "}<Ui as="span" className={"grow"} />{"\n        "}{e.type !== 'checkin.created' && canComment && getGoal(e.goalId) && !compact ? <Ui as="button" type={"button"} className={"ev-btn"} data-act={"comment"} data-id={esc(e.goalId)} aria-label={"回复"}>{icon('message-circle')}<Ui as="span">{"回复"}</Ui></Ui> : ''}{"\n        "}{e.type !== 'checkin.created' ? <Ui as="button" type={"button"} className={`ev-btn cheer${cheered ? ' on' : ''}`} data-act={"cheer"} data-seq={e.seq} aria-label={"点赞"} aria-pressed={Boolean(cheered)}>{icon('heart')}<Ui as="span">{cheers || ''}</Ui></Ui> : null}{"\n      "}</Ui>{"\n    "}{e.type === 'checkin.created' && getGoal(e.goalId) && !compact ? <><RecognitionControl event={e} /><EventFeedback event={e} canReply={canComment} /><CommentActions event={e} /></> : null}</Ui></Ui>;
}
export function grouped(events, options) {
  const groups = [];
  for (const event of events) {
    const day = localDate(event.at);
    if (groups.at(-1)?.day !== day) groups.push({ day, at: event.at, items: [] });
    groups.at(-1).items.push(event);
  }
  return groups.map(group => <React.Fragment key={group.day}><Ui as="h4" className="day" data-key={`day-${group.day}`}>{dayLabel(group.at)}</Ui><Ui as="ul" className="timeline" data-key={`tl-${group.day}`}>{group.items.map(event => eventItem(event, options))}</Ui></React.Fragment>);
}

// 一句话的“刚刚”滚动条
export function ticker(limit = 1) {
  const list = store.feed.filter(e => eventMatchesMonth(e) && e.type !== 'goal.updated').slice(0, limit);
  if (!list.length) return '';
  return joinNodes(list.map(e => {
    const info = describe(e);
    return <Ui as="div" className={`ticker-item${e.fresh && Date.now() - e.fresh < 8000 ? ' fresh' : ''}`} data-key={`tk-${e.seq}`} key={`tk-${e.seq}`}>{avatar(e.actorId, 'xs')}<Ui as="span" className={"ticker-text"}>{info.text}{info.quote ? `：${esc(info.quote.length > 40 ? info.quote.slice(0, 40) + '…' : info.quote)}` : info.sub && e.type === 'checkin.created' ? ` · ${info.sub}` : ''}</Ui><Ui as="time">{relTime(e.at)}</Ui></Ui>;
  }), '');
}

// 你不在的时候发生了什么
export function awaySummary() {
  if (!store.lastSeenSeq || !store.feedSeeded) return null;
  const list = store.feed.filter(e => eventMatchesMonth(e) && e.seq > store.lastSeenSeq && e.actorId !== store.me.id && !e.fresh);
  if (!list.length) return null;
  const count = type => list.filter(e => e.type === type).length;
  const helps = list.filter(e => e.type === 'checkin.created' && (e.data?.signal === 'help' || e.data?.confidence === 'low' || e.data?.blocker));
  return {
    total: list.length,
    progress: list.filter(e => e.type === 'checkin.created' && !e.data?.comment).length,
    created: count('goal.created') + count('goal.split'),
    achieved: count('goal.achieved') + count('goal.done'),
    help: helps.length,
    comments: list.filter(e => e.type === 'checkin.created' && e.data?.comment).length,
    people: new Set(list.map(e => e.actorId)).size,
    top: list.slice(0, 3),
    since: store.lastSeenAt,
    more: list.length >= 60
  };
}
