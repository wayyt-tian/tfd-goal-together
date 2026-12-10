import React, { useRef, useState } from "react";
// 卡片行内极速记进展（Inline Check-in）：不离开列表、2 步填数字+选周度信心，遇阻碍一键求援。
import { store, goal as getGoal, person, ancestors, children, mutate, setInlineOpen } from "./store.js";
import { icon, num, pct, toast, celebrate } from "./ui.jsx";
import { uid } from "./pickers.jsx";
import { openCheckin } from "./forms.jsx";

const CONFIDENCE_OPTS = [
  ['high', 'smile', '有把握'],
  ['medium', 'meh', '需盯紧'],
  ['low', 'life-buoy', '遇阻碍']
];

export function askCandidatesForGoal(g) {
  const map = new Map();
  const add = (uidVal, roleLabel) => {
    if (!uidVal || uidVal === store.me?.id || map.has(uidVal)) return;
    const p = person(uidVal);
    if (!p?.active) return;
    map.set(uidVal, { id: p.id, name: p.name, label: `${p.name}（${roleLabel}${p.title ? ' · ' + p.title : ''}）` });
  };
  add(g.ownerId, '目标负责人');
  for (const a of [...ancestors(g)].reverse()) add(a.ownerId, '上级目标负责人');
  if (store.me?.managerId) add(store.me.managerId, '直属上级');
  for (const m of g.memberIds || []) add(m, '协作者');
  return [...map.values()];
}

export function InlineCheckin({ goal }) {
  const isMeasure = goal.kind === 'measure';
  const isLeafAction = goal.kind === 'action' && !children(goal.id).length && !goal.doneAt;
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  const [confidence, setConfidence] = useState(goal.stat?.confidence || null);
  const [blocker, setBlocker] = useState(goal.stat?.confidence === 'low' ? goal.stat?.blocker || '' : '');
  const [askUserId, setAskUserId] = useState(goal.stat?.askUserId ? String(goal.stat.askUserId) : '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const recordId = useRef(uid('c').join(''));

  const helpers = askCandidatesForGoal(goal);
  const numVal = value !== '' && !Number.isNaN(Number(value)) ? Number(value) : null;
  const nextTotal = isMeasure && numVal !== null ? (goal.stat?.value || 0) + numVal : null;

  async function submit(event) {
    event.preventDefault();
    event.stopPropagation();
    if (pending) return;
    const trimmedNote = note.trim();
    const trimmedBlocker = confidence === 'low' ? blocker.trim() : '';
    const hasState = Boolean(confidence || trimmedBlocker || askUserId);
    if (numVal === null && !trimmedNote && !hasState && !done) {
      setError('填一个新增数字、写一句话或点选信心状态再提交。');
      return;
    }
    if (numVal !== null && numVal < 0 && !trimmedNote) {
      setError('冲减负数请补一句原因。');
      return;
    }
    setPending(true);
    setError('');
    try {
      const prevStatus = goal.stat?.status;
      if (done) {
        await mutate('POST', `/api/goals/${encodeURIComponent(goal.id)}/done`, { done: true, note: trimmedNote });
      }
      if (numVal !== null || hasState || (trimmedNote && !done)) {
        await mutate('POST', `/api/goals/${encodeURIComponent(goal.id)}/checkins`, {
          id: recordId.current,
          value: numVal,
          note: trimmedNote,
          confidence,
          blocker: trimmedBlocker,
          askUserId: confidence === 'low' && askUserId ? Number(askUserId) : null,
          date: store.today
        });
      }
      setInlineOpen(null);
      const fresh = getGoal(goal.id);
      if (fresh?.stat?.status === 'done' && prevStatus !== 'done') celebrate(`「${goal.title}」达成啦！`);
      else toast(confidence === 'low' ? '已披露阻碍并同步提醒相关同事' : '已记上进展，上级目标实时同步');
    } catch (err) {
      setError(err.message || '提交失败，请重试');
      setPending(false);
    }
  }

  return <form className="inline-checkin lift" data-inline-checkin={goal.id} onClick={e => e.stopPropagation()} onSubmit={submit}>
    <div className="ic-row">
      {isMeasure ? <label className="ic-num" aria-label={`新增 ${goal.unit}`}>
        <span>+</span>
        <input type="number" inputMode="decimal" step="any" name="inlineValue" placeholder="新增量" value={value} autoFocus={matchMedia('(hover: hover)').matches} disabled={pending} onChange={e => setValue(e.target.value)} />
        <em>{goal.unit}</em>
      </label> : isLeafAction ? <label className="ic-done">
        <input type="checkbox" checked={done} disabled={pending} onChange={e => setDone(e.target.checked)} />
        <span>标记已完成</span>
      </label> : null}
      <input className="ic-note" type="text" name="inlineNote" maxLength={200} placeholder="一句话进展（可留空）" value={note} disabled={pending} onChange={e => setNote(e.target.value)} aria-label="一句话进展" />
    </div>
    {nextTotal !== null ? <p className="ic-preview">记完累计 <b>{num(nextTotal)}</b> {goal.unit}{goal.target > 0 ? ` · ${pct(nextTotal / goal.target)}` : ''}</p> : null}
    <div className="ic-foot">
      <div className="ic-conf" role="group" aria-label="周度信心">
        {CONFIDENCE_OPTS.map(([key, ic, label]) => <button key={key} type="button" data-inline-conf={key} className={`chip-btn xs conf-${key}${confidence === key ? ' on' : ''}`} aria-pressed={confidence === key} disabled={pending} onClick={() => setConfidence(cur => cur === key ? null : key)}>
          {icon(ic)}{label}
        </button>)}
      </div>
      <div className="ic-actions">
        <button type="button" className="link sm" disabled={pending} onClick={() => { setInlineOpen(null); openCheckin(goal.id); }}>完整/@提及</button>
        <button type="button" className="btn ghost sm" data-inline-cancel="" disabled={pending} onClick={() => setInlineOpen(null)}>收起</button>
        <button type="submit" className="btn primary sm" data-inline-submit="" disabled={pending}>{icon('check')}{pending ? '提交中' : '记上'}</button>
      </div>
    </div>
    {confidence === 'low' ? <div className="ic-blocker">
      <input type="text" name="inlineBlocker" maxLength={200} placeholder="卡点说明：例如断货、排期冲突、需跨部门决策" value={blocker} disabled={pending} onChange={e => setBlocker(e.target.value)} aria-label="当前卡点说明" />
      {helpers.length ? <select name="inlineAsk" value={askUserId} disabled={pending} onChange={e => setAskUserId(e.target.value)} aria-label="请求谁协助">
        <option value="">请求协助同事（默认通知上级）</option>
        {helpers.map(h => <option key={h.id} value={h.id}>求助：{h.label}</option>)}
      </select> : null}
    </div> : null}
    {error ? <p className="ic-error" role="alert">{error}</p> : null}
  </form>;
}
