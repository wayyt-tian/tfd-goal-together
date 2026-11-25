import React, { useEffect, useRef, useState } from 'react';
import { get } from './api.js';
import { store, person, mutate, setNotificationsUnread } from './store.js';
import { avatar, icon, relTime, toast } from './ui.jsx';
import { MentionText, ReactionSummary, EventFeedback, reactionInfo } from './mentions.jsx';
import '../css/notifications.css';

function NotificationItem({ item, onRead, onRefresh }) {
  const [reading, setReading] = useState(false);
  const event = item.event;
  const title = event.data?.title || store.goals.get(item.goalId)?.title || '目标';
  const label = item.kind === 'mention' ? '在评论中 @ 了你' : '回复了你的评论';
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
      </> : <>
        {item.kind === 'reply' && item.sourceEvent ? <p className="notification-source">回复你的：<MentionText note={item.sourceEvent.data?.note} mentions={item.sourceEvent.data?.mentions} /></p> : null}
        <p className="notification-note"><MentionText note={event.data?.note} mentions={event.data?.mentions} /></p>
      </>}
      <div className="notification-meta"><time dateTime={item.at}>{relTime(item.at)}</time><a className="link" href={href} onClick={read}>查看原评论 {icon('arrow-right')}</a>{!item.readAt ? <button type="button" className="link notification-read" data-notification-read="" disabled={reading} onClick={read}>{reading ? '正在标记…' : '标为已读'}</button> : null}</div>
      {item.kind !== 'reaction' ? <EventFeedback event={event} onRespond={() => { read(); onRefresh(); }} /> : null}
    </div>
  </article>;
}

// 通知覆盖所有目标周期；目标月份只筛选下方的目标，不屏蔽同事的新消息。
export function NotificationInbox({ revision }) {
  const [filter, setFilter] = useState('all');
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const token = useRef(0);
  const visibleCount = useRef(6);
  const refreshList = () => setRefresh(value => value + 1);

  useEffect(() => {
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
      if (request !== token.current) return;
      setItems(data.items); setNext(data.next); setError(''); setLoaded(true);
      setNotificationsUnread(data.unreadCount);
    }).catch(error => {
      if (request === token.current) { setError(error.message); setLoaded(true); }
    });
    return () => { token.current++; };
  }, [revision, filter, refresh]);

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
    } catch (error) { if (request === token.current) setError(error.message); }
    finally { if (request === token.current) setLoadingMore(false); }
  }

  function read(id) {
    setItems(current => current.map(item => item.id === id ? { ...item, readAt: new Date().toISOString() } : item));
    refreshList();
  }
  function selectFilter(value) {
    if (value === filter) return;
    visibleCount.current = 6;
    setItems([]); setNext(null); setLoaded(false); setError(''); setFilter(value);
  }
  return <section className="notifications" data-key="notifications" aria-labelledby="notifications-title">
    <header className="notifications-head"><div><h2 id="notifications-title">{icon('bell')}提及与反馈{store.notificationsUnread > 0 ? <span className="notification-count">{store.notificationsUnread} 条未读</span> : null}</h2><p>同事 @ 你的消息，以及对你评论的回复和表情反馈。包含全部月份。</p></div>
      <div className="notifications-filters" aria-label="通知筛选"><button type="button" className={`chip-btn${filter === 'all' ? ' on' : ''}`} aria-pressed={filter === 'all'} onClick={() => selectFilter('all')}>全部</button><button type="button" className={`chip-btn${filter === 'unread' ? ' on' : ''}`} aria-pressed={filter === 'unread'} onClick={() => selectFilter('unread')}>未读</button></div>
    </header>
    {!loaded ? <div className="notification-loading" role="status"><span /><span /><span /><span className="sr-only">正在加载提及与反馈…</span></div> : null}
    {loaded && !items.length && !error ? <p className="notification-empty">{filter === 'unread' ? '未读消息都看完了。' : '暂时没有消息。同事在评论里 @ 你后，会在这里提醒你；可以直接回一个表情或写一句话。'}</p> : null}
    <div className="notification-list">{items.map(item => <NotificationItem key={item.id} item={item} onRead={read} onRefresh={refreshList} />)}</div>
    {error ? <div className="notification-error" role="alert"><p>{error}</p><button type="button" className="btn ghost sm" onClick={refreshList}>重新加载</button></div> : null}
    {next ? <button type="button" className="btn ghost more-btn" disabled={loadingMore} onClick={more}>{loadingMore ? '正在加载…' : '看更早的消息'}</button> : null}
  </section>;
}
