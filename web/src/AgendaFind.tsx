import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api } from './data';
import { useBackLayer } from './back-navigation';
import { findAgenda } from './agenda-find';
import type { AgendaItem } from './SuperAgentAgenda';
import type { Settings } from './types';

const batch = 20;

export function AgendaFind({ settings, demoItems, today, onSelect, onClose }: {
  settings: Settings;
  demoItems?: AgendaItem[];
  today: string;
  onSelect: (item: AgendaItem, items: AgendaItem[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [items, setItems] = useState<AgendaItem[]>([]);
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [limit, setLimit] = useState(batch);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const matches = useMemo(() => findAgenda(items, query, openOnly, today), [items, query, openOnly, today]);
  useBackLayer(true, onClose, 130);

  async function read(id?: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const next = demoItems ?? (await api<{ items: AgendaItem[] }>(
        settings, '/superagent/agenda', undefined, 'GET', false, { fresh: true, signal: controller.signal },
      )).items;
      if (controller.signal.aborted) return;
      if (!Array.isArray(next)) throw new Error();
      setItems(next);
      if (id) {
        // Another device can move or archive a result while this dialog is open.
        const item = next.find(candidate => candidate.id === id);
        if (item) onSelect(item, next);
        else setMessage('这条事项已归档或不可用，列表已更新。');
      }
    } catch {
      if (!controller.signal.aborted) {
        setItems([]);
        setMessage('未能读取最新日程，请重试。');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current?.focus();
    void read();
    return () => {
      pending.current?.abort();
      el.close();
    };
  }, [settings, demoItems]);

  return <dialog ref={dialog} className="sa-agenda-find" aria-label="跨月查找"
    onClose={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <header>
      <strong>跨月查找</strong>
      <button type="button" className="sa-personal-action" aria-label="关闭查找" onClick={onClose}><X size={17} /></button>
    </header>
    <input ref={input} type="text" inputMode="search" aria-label="查找日程和待办" placeholder="标题、备注、日期或时间"
      value={query} onChange={event => { setQuery(event.target.value); setLimit(batch); }} />
    <div className="sa-agenda-find-meta">
      <label><input type="checkbox" checked={openOnly} onChange={event => { setOpenOnly(event.target.checked); setLimit(batch); }} />只看未完成</label>
      <span role="status">{busy ? '正在读取…' : matches.length + ' 条'}</span>
    </div>
    {message && <div role="alert">{message} <button type="button" className="sa-personal-action" disabled={busy}
      onClick={() => void read()}>重新读取</button></div>}
    {!busy && !message && !matches.length && <p>{items.length ? '没有匹配的事项' : '还没有日程或待办'}</p>}
    <div className="sa-agenda-find-list" aria-busy={busy}>
      {matches.slice(0, limit).map(item =>
        <button type="button" key={item.id} disabled={busy} onClick={() => void read(item.id)}>
          <small>{item.date || '未排期'} {item.time} · {item.kind === 'todo' ? '待办' : '日程'}{item.done ? ' · 已完成' : ''}</small>
          <strong>{item.title}</strong>
          {item.notes && <span>{item.notes}</span>}
        </button>)}
      {limit < matches.length && <button type="button" disabled={busy} onClick={() => setLimit(value => value + batch)}>显示更多</button>}
    </div>
  </dialog>;
}
