import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { get } from './api.js';
import { store, goal as getGoal, person, teamSet, mutate } from './store.js';
import { icon, toast, confirmSheet } from './ui.jsx';
import '../css/mentions.css';

// 所有位置均为浏览器原生字符串的 UTF-16 下标；编辑到提及文字时取消该次提及。
function adjustMentions(previous, next, mentions) {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let oldEnd = previous.length, newEnd = next.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === next[newEnd - 1]) { oldEnd--; newEnd--; }
  const shift = newEnd - oldEnd;
  return mentions.flatMap(mention => {
    if (mention.end <= start) return [mention];
    if (mention.start >= oldEnd) return [{ ...mention, start: mention.start + shift, end: mention.end + shift }];
    return [];
  }).filter(mention => next.slice(mention.start, mention.end) === '@' + mention.name);
}

export function readMentionDraft(form, name = 'note') {
  const raw = form.querySelector(`textarea[name="${name}"]`)?.value || '';
  const offset = raw.length - raw.trimStart().length;
  const note = raw.trim();
  let mentions = [];
  try { mentions = JSON.parse(form.querySelector(`input[name="${name}-mentions"]`)?.value || '[]'); } catch { /* 没有提及 */ }
  return { note, mentions: mentions.map(({ userId, start, end }) => ({ userId, start: start - offset, end: end - offset })).filter(item => item.start >= 0 && item.end <= note.length) };
}

function candidateMeta(goalId, candidate) {
  const p = person(candidate.id);
  const g = getGoal(goalId);
  const team = store.access ? teamSet() : new Set();
  let tag = '';
  if (g && (g.ownerId === candidate.id || g.memberIds.includes(candidate.id))) tag = '目标相关';
  else if (p.departmentId !== null && p.departmentId === store.me?.departmentId) tag = '同部门';
  else if (candidate.id === store.me?.managerId || team.has(candidate.id)) tag = '汇报线';
  const subtitle = p.title ? `${candidate.dept} · ${p.title}` : candidate.dept;
  return { tag, subtitle };
}

export function MentionInput({ goalId, name = 'note', rows = 3, placeholder = '说说最新情况，输入 @ 提醒同事', autoFocus = false, label = '评论内容', disabled = false, initialNote = '', initialMentions = [] }) {
  const textarea = useRef(null), popup = useRef(null);
  const id = useId().replaceAll(':', '');
  const [note, setNote] = useState(initialNote), [mentions, setMentions] = useState(() => initialMentions.map(item => ({ ...item })));
  const [trigger, setTrigger] = useState(null), [items, setItems] = useState([]);
  const [selected, setSelected] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const composing = useRef(false), selection = useRef(0);
  const query = trigger?.query ?? null;
  const open = trigger !== null;
  const findTrigger = (text, caret, currentMentions = mentions) => {
    selection.current = caret;
    if (composing.current || currentMentions.some(item => caret > item.start && caret <= item.end)) { setTrigger(null); return; }
    const prefix = text.slice(0, caret), at = prefix.lastIndexOf('@');
    if (at < 0 || /[\w.+-]/.test(text[at - 1] || '') || currentMentions.some(item => item.start < caret && item.end > at)) { setTrigger(null); return; }
    const rawQuery = prefix.slice(at + 1);
    if (rawQuery.length > 30 || /[\s\u3000@]/.test(rawQuery)) { setTrigger(null); return; }
    setTrigger({ start: at, end: caret, query: rawQuery });
  };
  const update = (text, caret) => {
    let changed = adjustMentions(note, text, mentions);
    if (trigger && caret > trigger.start + 1 && /^[ \u3000]$/.test(text[caret - 1]) && changed.length < 10 && !changed.some(item => item.start === trigger.start)) {
      const typedName = text.slice(trigger.start + 1, caret - 1);
      const exact = typedName ? items.filter(candidate => candidate.name === typedName) : [];
      if (exact.length === 1 && text.slice(trigger.start, trigger.start + 1 + exact[0].name.length) === '@' + exact[0].name) {
        changed = [...changed, { userId: exact[0].id, start: trigger.start, end: trigger.start + 1 + exact[0].name.length, name: exact[0].name }].sort((a, b) => a.start - b.start);
      }
    }
    setNote(text); setMentions(changed); findTrigger(text, caret, changed);
  };
  useEffect(() => {
    const form = textarea.current?.form;
    const reset = () => { setNote(''); setMentions([]); setTrigger(null); };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, []);
  useEffect(() => {
    if (query === null) return;
    let alive = true;
    setLoading(true); setError(''); setItems([]); setSelected(0);
    const timer = setTimeout(async () => {
      try {
        const result = await get(`/api/goals/${encodeURIComponent(goalId)}/mention-candidates?q=${encodeURIComponent(query)}`);
        if (alive) setItems(result.items || []);
      } catch (failure) { if (alive) setError(failure.message); }
      finally { if (alive) setLoading(false); }
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [goalId, query]);
  useLayoutEffect(() => {
    if (!open || !popup.current || !textarea.current) return;
    const node = popup.current;
    const position = () => {
      const rect = textarea.current.getBoundingClientRect();
      const width = Math.min(340, window.innerWidth - 24);
      const height = Math.min(300, Math.max(160, window.innerHeight - 32));
      const below = window.innerHeight - rect.bottom;
      const top = below >= Math.min(260, height) ? rect.bottom + 6 : Math.max(12, rect.top - Math.min(node.scrollHeight || 260, height) - 6);
      Object.assign(node.style, { left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) + 'px', top: top + 'px', width: width + 'px', maxHeight: height + 'px' });
    };
    if (node.showPopover && !node.matches(':popover-open')) node.showPopover();
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    const outside = event => { if (!node.contains(event.target) && !textarea.current?.closest('.mention-editor')?.contains(event.target)) setTrigger(null); };
    document.addEventListener('pointerdown', outside);
    return () => {
      if (node.hidePopover && node.matches(':popover-open')) node.hidePopover();
      window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open, loading, items.length, error]);
  useEffect(() => {
    if (open && items[selected]) popup.current?.querySelector(`[data-user-id="${items[selected].id}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, selected, items]);
  const choose = candidate => {
    if (!trigger || !candidate) return;
    if (mentions.length >= 10) { setError('一条评论最多插入 10 次提及，请删去一处后再选择。'); return; }
    const text = '@' + candidate.name, replacement = text + ' ';
    const next = note.slice(0, trigger.start) + replacement + note.slice(trigger.end);
    if (next.length > 300) { setError('评论最多 300 个字，请删减后再提醒同事。'); return; }
    const changed = adjustMentions(note, next, mentions);
    setNote(next); setMentions([...changed, { userId: candidate.id, start: trigger.start, end: trigger.start + text.length, name: candidate.name }].sort((a, b) => a.start - b.start));
    setTrigger(null);
    const caret = trigger.start + replacement.length;
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(caret, caret); selection.current = caret; });
  };
  const startMention = () => {
    const caret = textarea.current.selectionStart ?? selection.current;
    const end = textarea.current.selectionEnd ?? caret;
    const padding = caret && /[\w.+-]/.test(note[caret - 1]) ? ' ' : '';
    const next = note.slice(0, caret) + padding + '@' + note.slice(end);
    if (next.length > 300) return;
    update(next, caret + padding.length + 1);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(caret + padding.length + 1, caret + padding.length + 1); });
  };
  const names = [...new Map(mentions.map(item => [item.userId, item.name])).values()];
  return <div className="mention-editor">
    <textarea ref={textarea} name={name} rows={rows} maxLength={300} placeholder={placeholder} autoFocus={autoFocus} aria-label={label} disabled={disabled}
      value={note} aria-autocomplete="list" aria-expanded={open} aria-controls={open ? id + '-list' : undefined} aria-activedescendant={open && items[selected] ? `${id}-${items[selected].id}` : undefined}
      onChange={event => update(event.target.value, event.target.selectionStart)}
      onClick={event => findTrigger(event.target.value, event.target.selectionStart)}
      onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) findTrigger(event.currentTarget.value, event.currentTarget.selectionStart); }}
      onCompositionStart={() => { composing.current = true; setTrigger(null); }}
      onCompositionEnd={event => { composing.current = false; findTrigger(event.currentTarget.value, event.currentTarget.selectionStart); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229 || !open) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setTrigger(null); }
        else if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setSelected(index => items.length ? (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length : 0); }
        else if (event.key === 'Enter' && items[selected]) { event.preventDefault(); choose(items[selected]); }
        else if (event.key === 'Tab') setTrigger(null);
      }} />
    <input type="hidden" name={name + '-mentions'} value={JSON.stringify(mentions)} readOnly />
    <div className="mention-tools"><button type="button" data-mention-open="" className="mention-open" onClick={startMention} disabled={disabled}><b aria-hidden="true">@</b> 提醒同事</button><small>{names.length ? `将提醒：${names.join('、')}` : '选择同事后，对方会在“我的”收到提醒'}</small></div>
    {open && <div ref={popup} popover="manual" className="mention-pop" role="listbox" id={id + '-list'} aria-label="选择要提醒的同事">
      <div className="mention-pop-head"><b>提醒哪位同事</b><button type="button" className="icon-btn xs" aria-label="关闭同事列表" onClick={() => { setTrigger(null); textarea.current?.focus(); }}>{icon('x')}</button></div>
      <p className="mention-scope">仅列出可查看这个目标的在职同事（目标相关与同部门置顶）</p>
      {loading ? <p className="mention-status" role="status">正在查找同事…</p> : error ? <p className="mention-status error" role="alert">{error}</p> : items.length ? items.map((candidate, index) => {
        const meta = candidateMeta(goalId, candidate);
        return <button key={candidate.id} id={`${id}-${candidate.id}`} role="option" aria-selected={index === selected} type="button" data-user-id={candidate.id} className={'mention-option' + (index === selected ? ' selected' : '')} onPointerDown={event => event.preventDefault()} onMouseEnter={() => setSelected(index)} onClick={() => choose(candidate)}>
          <span className="mention-option-text">
            <b className="mention-option-name">{candidate.name}{candidate.id === store.me?.id ? '（我）' : ''}{meta.tag ? <em className="tag muted">{meta.tag}</em> : null}</b>
            <small className="mention-option-dept">{meta.subtitle}</small>
          </span>
        </button>;
      }) : <p className="mention-status">{query && store.me?.name && store.me.name.includes(query.trim()) ? '不用 @ 自己，输入其他同事姓名即可提醒对方。' : '没有找到同事，试试姓名、职位或部门。'}</p>}
    </div>}
  </div>;
}

export function MentionText({ note = '', mentions = [] }) {
  const parts = []; let cursor = 0;
  for (const item of [...mentions].sort((a, b) => a.start - b.start)) {
    if (!Number.isInteger(item.start) || !Number.isInteger(item.end) || item.start < cursor || item.end > note.length || item.end <= item.start) continue;
    parts.push(note.slice(cursor, item.start));
    parts.push(<span className="mention-text" key={item.start} title={`已提醒 ${item.name || person(item.userId).name}`}>{note.slice(item.start, item.end)}</span>);
    cursor = item.end;
  }
  parts.push(note.slice(cursor));
  return <>{parts}</>;
}

export const REACTIONS = [
  { key: 'get', label: '收到', icon: 'circle-check' },
  { key: 'like', label: '赞', icon: 'thumbs-up' },
  { key: 'cheer', label: '加油', icon: 'flame' }
];
export const reactionInfo = key => REACTIONS.find(choice => choice.key === (key === 'ok' ? 'get' : key));

// 已发生的回复与可选操作分开：这里从不为尚未选择的表情占位。
export function ReactionSummary({ reactions = [] }) {
  const selected = REACTIONS.flatMap(choice => {
    const ids = [...new Set(reactions.filter(item => reactionInfo(item.key)?.key === choice.key).flatMap(item => item.userIds || []))];
    return ids.length ? [{ ...choice, ids }] : [];
  });
  if (!selected.length) return null;
  return <div className="reaction-summary" role="list" aria-label="已收到的表情回复">{selected.map(choice => {
    const names = choice.ids.map(id => person(id).name);
    return <span key={choice.key} role="listitem" data-reaction-result={choice.key} className={`reaction-result reaction-${choice.key}`} title={`${names.join('、')} · ${choice.label}`}>
      {icon(choice.icon)}<b>{choice.label}</b><span className="reaction-names">{names.slice(0, 2).join('、')}{names.length > 2 ? ` 等 ${names.length} 人` : ''}</span>
    </span>;
  })}</div>;
}

function ReactionPicker({ event, reactions, onChange, onText, onCancel }) {
  const [pending, setPending] = useState(false);
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  const mine = reactions.find(item => item.userIds.includes(store.me.id));
  const pick = async key => {
    if (pending) return;
    setPending(true);
    try {
      const result = await mutate('POST', `/api/events/${event.seq}/reaction`, { reaction: key });
      onChange(result);
      toast(key === null ? '已取消表情回复' : '已回复，评论发起者会收到提醒');
    } catch (failure) { toast(failure.status === 404 ? '这条评论已无法反馈，请刷新页面确认它是否仍可查看。' : failure.message, 'error'); }
    finally { setPending(false); }
  };
  return <div className="reply-options" role="group" aria-label="选择回复方式" onKeyDown={event => { if (event.key === 'Escape' && !pending) { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <p>回复 {person(event.actorId).name}</p>
    <div className="reply-options-list">{REACTIONS.map((choice, index) => <button key={choice.key} ref={index === 0 ? first : undefined} type="button" data-reaction={choice.key} className={'reaction-btn' + (reactionInfo(mine?.key)?.key === choice.key ? ' on' : '')} aria-pressed={reactionInfo(mine?.key)?.key === choice.key} disabled={pending} onClick={() => pick(choice.key)}>{icon(choice.icon)}<b>{choice.label}</b></button>)}
      <button type="button" className="reaction-btn" data-reply-text="" disabled={pending} onClick={onText}>{icon('message-circle')}文字回复</button>
    </div>
    <div className="reply-options-actions">{mine ? <button type="button" className="link" data-reaction-cancel="" disabled={pending} onClick={() => pick(null)}>取消表情回复</button> : null}<button type="button" className="link" disabled={pending} onClick={onCancel}>收起</button></div>
  </div>;
}

export function ReplyComposer({ event, onSent, onCancel }) {
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const recordId = useRef('c-' + (crypto.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)));
  const submit = async form => {
    if (pending) return;
    const draft = readMentionDraft(form);
    if (!draft.note) { setError('写一句回复再发送吧。'); form.querySelector('textarea')?.focus(); return; }
    setPending(true); setError('');
    try {
      const result = await mutate('POST', `/api/goals/${encodeURIComponent(event.goalId)}/checkins`, { id: recordId.current, ...draft, replyTo: event.seq });
      form.reset(); toast('回复已发送，对方会收到提醒'); onSent?.(result);
    } catch (failure) { setError(failure.status === 404 ? '这条评论已无法回复，请刷新页面确认它是否仍可查看。你的回复草稿已保留。' : failure.message); }
    finally { setPending(false); }
  };
  return <form className="reply-composer" onSubmit={event => { event.preventDefault(); submit(event.currentTarget); }}>
    <p>回复 <b>{person(event.actorId).name}</b></p>
    <MentionInput goalId={event.goalId} rows={2} label="回复内容" autoFocus placeholder="写一句回复，也可以 @ 其他同事" disabled={pending} />
    {error && <p className="reply-error" role="alert">{error}</p>}
    <div className="reply-actions">{onCancel && <button type="button" className="btn ghost sm" onClick={onCancel} disabled={pending}>取消</button>}<button type="submit" className="btn primary sm" data-reply-send="" disabled={pending}>{icon('send')}{pending ? '发送中…' : '发送回复'}</button></div>
  </form>;
}

export function RecognitionControl({ event }) {
  const g = getGoal(event.goalId);
  const [pending, setPending] = useState(false);
  const [recognizedBy, setRecognizedBy] = useState(event.data?.recognizedBy || null);
  const [recognizedNote, setRecognizedNote] = useState(event.data?.recognizedNote || '');
  useEffect(() => {
    setRecognizedBy(event.data?.recognizedBy || null);
    setRecognizedNote(event.data?.recognizedNote || '');
  }, [event.data?.recognizedBy, event.data?.recognizedNote]);

  if (!g || event.type !== 'checkin.created' || event.data?.comment || event.data?.voided || !event.refId) return null;
  const isCollaboratorEntry = event.actorId !== g.ownerId;
  const canRecognize = Boolean(g.perms?.recognize && event.actorId !== store.me.id);
  if (!recognizedBy && (!isCollaboratorEntry || !canRecognize)) return null;

  const toggle = async () => {
    if (pending) return;
    setPending(true);
    try {
      const cancel = Boolean(recognizedBy);
      const res = await mutate('POST', `/api/checkins/${encodeURIComponent(event.refId)}/recognize`, cancel ? { cancel: true } : { note: '协作交付已确认计入周期成果' });
      setRecognizedBy(res.recognizedBy);
      setRecognizedNote(res.recognizedNote || '');
      toast(cancel ? '已取消协作贡献确认' : '已确认协作贡献，已计入对方周期成果快照');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setPending(false);
    }
  };

  return <div className="recognition-bar">
    {recognizedBy ? <span className="chip tone-ok sm" data-recognized-badge="">{icon('trophy')}{person(recognizedBy).name} 已确认协作贡献{recognizedNote ? ` · ${recognizedNote}` : ''}</span> : null}
    {canRecognize ? <button type="button" className={`ev-btn${recognizedBy ? ' on' : ''}`} data-recognize-checkin={event.refId} disabled={pending} onClick={toggle}>
      {icon('hand-heart')}{pending ? '处理中…' : recognizedBy ? '取消确认' : '确认协作贡献'}
    </button> : null}
  </div>;
}

export function EventFeedback({ event, canReply = true, onRespond }) {
  const [mode, setMode] = useState(null);
  const [reactions, setReactions] = useState(event.reactions || []);
  const trigger = useRef(null);
  useEffect(() => setReactions(event.reactions || []), [event.reactions]);
  if (event.data?.voided) return null;
  const canRespond = canReply && event.actorId !== store.me.id;
  const mine = reactions.some(item => item.userIds.includes(store.me.id));
  const close = () => { setMode(null); requestAnimationFrame(() => trigger.current?.focus()); };
  if (!canRespond && !reactions.some(item => item.userIds.length)) return null;
  return <div className="event-feedback"><div className="event-feedback-tools"><ReactionSummary reactions={reactions} />{canRespond && <button ref={trigger} type="button" className="ev-btn reply-open" data-reply-open="" aria-expanded={mode !== null} onClick={() => mode ? close() : setMode('choose')}>{icon('message-circle')}{mine ? '修改回复' : '回复'}</button>}</div>
    {mode === 'choose' ? <ReactionPicker event={event} reactions={reactions} onCancel={close} onText={() => setMode('text')} onChange={result => { setReactions(result.reactions || []); close(); onRespond?.(result); }} /> : null}
    {mode === 'text' ? <ReplyComposer event={event} onCancel={close} onSent={result => { close(); onRespond?.(result); }} /> : null}
  </div>;
}

function CommentEditForm({ event, onCancel, onSent }) {
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const recordId = useRef('c-' + (crypto.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)));
  async function submit(form) {
    if (pending) return;
    const draft = readMentionDraft(form);
    if (!draft.note) { setError('写好更正后的内容再发送吧。'); form.querySelector('textarea')?.focus(); return; }
    setPending(true); setError('');
    try {
      await mutate('POST', `/api/checkins/${encodeURIComponent(event.refId)}/rewrite`, { id: recordId.current, ...draft });
      toast('更正已发送，旧内容已撤回'); onSent();
    } catch (failure) {
      setError(failure.status === 404 ? '原评论或所回复的内容已无法查看，请确认后重试。你的修改草稿已保留。' : failure.message);
    } finally { setPending(false); }
  }
  return <form className="comment-edit-form" data-comment-edit-form="" onSubmit={event => { event.preventDefault(); submit(event.currentTarget); }}>
    <p>{event.data?.replyTo ? '修改这条回复' : '修改这条评论'}</p>
    <small className="comment-edit-hint">发送更正后，旧内容会撤回，改后的内容作为新评论发送。</small>
    <MentionInput goalId={event.goalId} initialNote={event.data?.note || ''} initialMentions={event.data?.mentions || []} label="修改评论内容" rows={3} autoFocus disabled={pending} />
    {error ? <p className="reply-error" role="alert">{error}</p> : null}
    <div className="reply-actions"><button type="button" className="btn ghost sm" data-comment-edit-cancel="" disabled={pending} onClick={onCancel}>取消</button><button type="submit" className="btn primary sm" data-comment-edit-send="" disabled={pending}>{icon('send')}{pending ? '发送中…' : '发送更正'}</button></div>
  </form>;
}

export function CommentActions({ event }) {
  const [editing, setEditing] = useState(false), [pending, setPending] = useState(false);
  const [withdrawn, setWithdrawn] = useState(Boolean(event.data?.voided));
  const editButton = useRef(null);
  useEffect(() => setWithdrawn(Boolean(event.data?.voided)), [event.data?.voided]);
  if (event.type !== 'checkin.created' || !event.data?.comment || event.actorId !== store.me.id || !event.refId || !store.goals.has(event.goalId)) return null;
  async function withdraw() {
    if (pending) return;
    const confirmed = await confirmSheet({ title: '撤回这条评论？', text: '撤回后正文与相关通知将不再展示，历史记录会保留。需要更正文字，也可以选择“修改重发”。', ok: '撤回' });
    if (!confirmed) return;
    setPending(true);
    try {
      await mutate('POST', `/api/checkins/${encodeURIComponent(event.refId)}/void`, {});
      setWithdrawn(true); setEditing(false); toast('评论已撤回');
    } catch (failure) { toast(failure.message, 'error'); }
    finally { setPending(false); }
  }
  function close() { setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); }
  return <div className="comment-own-actions">
    <div className="comment-own-buttons">
      {!withdrawn ? <button type="button" className="ev-btn" data-comment-withdraw="" disabled={pending || editing} onClick={withdraw}>{icon('rotate-ccw')}{pending ? '撤回中…' : '撤回'}</button> : null}
      <button ref={editButton} type="button" className="ev-btn" data-comment-rewrite="" disabled={pending || editing} onClick={() => setEditing(true)}>{icon('pencil')}{withdrawn ? '重新编辑' : '修改重发'}</button>
    </div>
    {editing ? <CommentEditForm event={event} onCancel={close} onSent={() => { setWithdrawn(true); close(); }} /> : null}
  </div>;
}
