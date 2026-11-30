import React, { useEffect, useRef, useState } from 'react';
import { get } from './api.js';
import { store, person, mutate, setNotificationsUnread } from './store.js';
import { avatar, icon, num, relTime, toast } from './ui.jsx';
import { MentionText, ReactionSummary, EventFeedback, reactionInfo } from './mentions.jsx';
import '../css/notifications.css';

let openHandler = null;
export function openNotificationCenter(preferredFilter = null) {
  openHandler?.(preferredFilter);
}

function notificationLabel(kind) {
  if (kind === 'mention') return '在评论中 @ 了你';
  if (kind === 'help_request') return '在目标进展中向你发起支持求助';
  if (kind === 'recognition') return '确认了你的协作贡献';
  if (kind === 'reaction') return '对你的评论作了反馈';
  return '回复了你的评论';
}

function NotificationItem({ item, onRead, onRefresh, onNavigate }) {
  const [reading, setReading] = useState(false);
  const event = item.event;
  const title = event.data?.title || store.goals.get(item.goalId)?.title || '目标';
  const label = notificationLabel(item.kind);
  const targetSeq = item.kind === 'reply' ? item.sourceEvent?.seq || event.seq : event.seq;
  const href = `#/g/${encodeURIComponent(item.goalId)}/feed?event=${targetSeq}&month=${store.month}`;
  async function read() {
    if (item.readAt || reading) return;
    setReading(true);
    try {
      await mutate('POST', `/api/notifications/${encodeURIComponent(item.id)}/read`, { read: true });
      onRead(item.id);
    } catch (error) { toast(error.message, 'error'); }
    finally { setReading(false); }
  }
  return <article className={`notification-item${item.readAt ? '' : ' unread'}`} data-notification-id={item.id}>
    <div className="notification-avatar">{avatar(item.actorId, 'sm')}</div>
    <div className="notification-content">
      <div className="notification-heading"><p><b>{person(item.actorId).name}</b> {label}</p><span className="notification-state">{item.readAt ? '已读' : '未读'}</span></div>
      <p className="notification-goal">{title}</p>
      {item.kind === 'reaction' ? <>
        <ReactionSummary reactions={reactionInfo(item.reaction) ? [{ key: item.reaction, userIds: [item.actorId] }] : []} />
        <p className="notification-source reaction-source">你的评论：<MentionText note={event.data?.note} mentions={event.data?.mentions} /></p>
      </> : item.kind === 'recognition' ? <>
        <p className="notification-source"><span className="chip tone-ok sm">{icon('trophy')}已计入周期成果快照</span>{event.data?.value !== null && event.data?.value !== undefined ? ` 贡献 +${num(event.data.value)} ${event.data?.unit || ''}` : ''}</p>
        {event.data?.recognizedNote || event.data?.note ? <p className="notification-note">{event.data?.recognizedNote || event.data?.note}</p> : null}
      </> : <>
        {item.kind === 'help_request' && event.data?.blocker ? <p className="notification-source"><span className="chip tone-help sm">{icon('life-buoy')}卡点</span> {event.data.blocker}</p> : null}
        {item.kind === 'reply' && item.sourceEvent ? <p className="notification-source">回复你的：<MentionText note={item.sourceEvent.data?.note} mentions={item.sourceEvent.data?.mentions} /></p> : null}
        {event.data?.note ? <p className="notification-note"><MentionText note={event.data?.note} mentions={event.data?.mentions} /></p> : null}
      </>}
      <div className="notification-meta"><time dateTime={item.at}>{relTime(item.at)}</time><a className="link" href={href} onClick={() => { read(); onNavigate?.(); }}>{['help_request', 'recognition'].includes(item.kind) ? '查看目标动态' : '查看原评论'} {icon('arrow-right')}</a>{!item.readAt ? <button type="button" className="link notification-read" data-notification-read="" disabled={reading} onClick={read}>{reading ? '正在标记…' : '标为已读'}</button> : null}</div>
      {!['reaction', 'recognition'].includes(item.kind) ? <EventFeedback event={event} onRespond={() => { read(); onRefresh(); }} /> : null}
    </div>
  </article>;
}

// 右上角全局「消息中心」：将 @ 提及、表情反馈、留言回复与贡献确认收敛至顶栏角标入口，不挤占「我的」主视区目标与风险空间。
export function NotificationCenter({ userId, revision, unread = 0 }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [readingAll, setReadingAll] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const token = useRef(0);
  const visibleCount = useRef(8);
  const refreshList = () => setRefresh(value => value + 1);

  useEffect(() => {
    setOpen(false);
    setFilter('all');
    setItems([]);
    setNext(null);
    setLoaded(false);
    setError('');
  }, [userId]);

  useEffect(() => {
    openHandler = preferredFilter => {
      if (preferredFilter === 'unread' || preferredFilter === 'all') {
        setFilter(preferredFilter);
      }
      setOpen(true);
    };
    return () => {
      if (openHandler) openHandler = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = event => {
      const target = event.target;
      if (rootRef.current?.contains(target)) return;
      if (target instanceof Element && (target.closest('.mention-pop') || target.closest('dialog'))) return;
      setOpen(false);
    };
    const onKeyDown = event => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.mention-pop:popover-open') || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const request = ++token.current;
    setLoadingMore(false);
    (async () => {
      const found = [];
      let data, cursor = null;
      do {
        data = await get(`/api/notifications?limit=${Math.min(50, visibleCount.current - found.length)}&filter=${filter}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (request !== token.current) return;
        found.push(...data.items); cursor = data.next;
      } while (cursor && found.length < visibleCount.current);
      return { ...data, items: found };
    })().then(data => {
      if (!data || request !== token.current) return;
      setItems(data.items); setNext(data.next); setError(''); setLoaded(true);
      setNotificationsUnread(data.unreadCount);
    }).catch(err => {
      if (request === token.current) { setError(err.message); setLoaded(true); }
    });
    return () => { token.current++; };
  }, [open, revision, filter, refresh]);

  async function more() {
    if (!next || loadingMore) return;
    const request = token.current;
    setLoadingMore(true);
    try {
      const data = await get(`/api/notifications?limit=6&filter=${filter}&before=${encodeURIComponent(next)}`);
      if (request !== token.current) return;
      setItems(current => [...new Map([...current, ...data.items].map(item => [item.id, item])).values()]);
      visibleCount.current += data.items.length;
      setNext(data.next); setError(''); setNotificationsUnread(data.unreadCount);
    } catch (err) { if (request === token.current) setError(err.message); }
    finally { if (request === token.current) setLoadingMore(false); }
  }

  function read(id) {
    setItems(current => current.map(item => item.id === id ? { ...item, readAt: new Date().toISOString() } : item));
    refreshList();
  }

  async function readAllVisible() {
    const unreadItems = items.filter(item => !item.readAt);
    if (!unreadItems.length || readingAll) return;
    setReadingAll(true);
    try {
      for (const item of unreadItems) {
        await mutate('POST', `/api/notifications/${encodeURIComponent(item.id)}/read`, { read: true });
      }
      setItems(current => current.map(item => ({ ...item, readAt: item.readAt || new Date().toISOString() })));
      refreshList();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setReadingAll(false);
    }
  }

  function selectFilter(value) {
    if (value === filter) return;
    visibleCount.current = 8;
    setItems([]); setNext(null); setLoaded(false); setError(''); setFilter(value);
  }

  const hasVisibleUnread = items.some(item => !item.readAt);

  return <div ref={rootRef} className="notif-center">
    <button
      ref={triggerRef}
      type="button"
      className={`notif-btn${open ? ' on' : ''}${unread > 0 ? ' has-unread' : ''}`}
      data-notif-toggle=""
      aria-label={unread > 0 ? `消息中心（${unread} 条未读）` : '消息中心'}
      aria-expanded={open}
      aria-haspopup="dialog"
      onClick={() => setOpen(cur => !cur)}
    >
      {icon('bell')}
      <span className="notif-btn-label">消息</span>
      {unread > 0 ? <em className="badge" data-notif-badge="" aria-label={`${unread} 条未读提醒`}>{unread > 99 ? '99+' : unread}</em> : null}
    </button>
    {open ? <section className="notifications notif-panel" data-key="notifications" role="dialog" aria-modal="false" aria-labelledby="notifications-title">
      <header className="notifications-head">
        <div className="notifications-title-group">
          <h2 id="notifications-title">{icon('bell')}消息中心{unread > 0 ? <span className="notification-count">{unread} 条未读</span> : null}</h2>
          {hasVisibleUnread ? <button type="button" className="link sm" data-notif-read-all="" disabled={readingAll} onClick={readAllVisible}>{readingAll ? '处理中…' : '本页已读'}</button> : null}
        </div>
        <div className="notifications-filters" aria-label="通知筛选">
          <button type="button" className={`chip-btn xs${filter === 'all' ? ' on' : ''}`} aria-pressed={filter === 'all'} onClick={() => selectFilter('all')}>全部</button>
          <button type="button" className={`chip-btn xs${filter === 'unread' ? ' on' : ''}`} aria-pressed={filter === 'unread'} onClick={() => selectFilter('unread')}>未读</button>
          <button type="button" className="icon-btn xs notif-close" aria-label="关闭消息中心" onClick={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); }}>{icon('x')}</button>
        </div>
      </header>
      <div className="notification-scroll">
        {!loaded ? <div className="notification-loading" role="status"><span /><span /><span className="sr-only">正在加载消息提醒…</span></div> : null}
        {loaded && !items.length && !error ? <p className="notification-empty">{filter === 'unread' ? '没有未读消息，所有互动都已处理完毕。' : '暂无 @ 提及、评论回复或互动提醒。'}</p> : null}
        <div className="notification-list">{items.map(item => <NotificationItem key={item.id} item={item} onRead={read} onRefresh={refreshList} onNavigate={() => setOpen(false)} />)}</div>
        {error ? <div className="notification-error" role="alert"><p>{error}</p><button type="button" className="btn ghost sm" onClick={refreshList}>重新加载</button></div> : null}
        {next ? <button type="button" className="btn ghost sm more-btn" disabled={loadingMore} onClick={more}>{loadingMore ? '正在加载…' : '看更早的消息'}</button> : null}
      </div>
    </section> : null}
  </div>;
}
