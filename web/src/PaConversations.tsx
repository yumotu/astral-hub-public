import { useState } from 'react';
import { Check, Laptop, MessageCircle, Search, SquarePen, X } from 'lucide-react';
import { findProjects } from './project-finder';
import { conversationKey, type PaDrafts } from './pa-unsent-drafts';
import type { ChatEntry } from './pa-chat-session';
import type { OutboxRow } from './message-outbox';
import './pa-conversations.css';

type Props = {
  conversations: ChatEntry[];
  legacyOffline?: boolean;
  state: 'loading' | 'ready' | 'error';
  drafts: PaDrafts;
  rows: readonly OutboxRow[];
  selected?: string;
  blocked: string;
  choose: (id: string) => void;
  refresh: () => void;
};
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
export default function PaConversations({
  conversations,
  state,
  legacyOffline,
  drafts,
  rows,
  selected,
  blocked,
  choose,
  refresh,
}: Props) {
  const [query, setQuery] = useState('');
  const [onlyDrafts, setOnlyDrafts] = useState(false);
  const needle = normalize(query.trim());
  const receiptIds = new Set(
    rows
      .filter(
        (row) => row.status === 'unknown' || row.status === 'rejected' || row.status === 'held',
      )
      .map((row) => row.payload.conversationId),
  );
  const notes = (id: string) => {
    const key = conversationKey(id);
    const count = drafts.attachmentCounts?.get(key);
    const saved = drafts.entries.get(key);
    if (count) return '有附件草稿';
    if (saved?.submission) return '';
    return saved ? '有草稿' : '';
  };
  const draft = notes('');
  const kept = conversations.filter(
    (item) =>
      (!onlyDrafts || notes(item.id)) && (!needle || normalize(item.title).includes(needle)),
  );
  const suffix = new Map(
    findProjects(
      conversations.map(({ id, title }) => ({ id, name: title || '未命名对话' })),
      '',
    ).map(({ project, suffix }) => [project.id, suffix]),
  );

  return (
    <div className="pa-rooms">
      {blocked && <p role="status">{blocked}</p>}
      {(state === 'error' || legacyOffline) && (
        <div className="pa-notice">
          {legacyOffline?'旧会话暂时无法读取':'会话列表暂时无法更新'}
          <button type="button" onClick={refresh}>
            重试读取会话
          </button>
        </div>
      )}
      <button
        type="button"
        className="pa-room-row"
        onClick={() => choose('')}
        disabled={!!blocked}
        aria-pressed={selected === ''}
      >
        <SquarePen size={18} strokeWidth={1.75} aria-hidden />
        <span>
          <strong>{draft ? '继续新对话草稿' : '新建对话'}</strong>
          <small>{draft || '发送第一条消息后创建'}</small>
        </span>
        {selected === '' && <Check size={16} aria-hidden />}
      </button>
      <div className="pa-room-filters">
        <div className="pa-room-query">
          <Search size={17} strokeWidth={1.75} aria-hidden />
          <input
            aria-label="查找会话标题"
            placeholder="查找会话"
            type="search"
            autoComplete="off"
            maxLength={120}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" aria-label="清空查找" onClick={() => setQuery('')}>
              <X size={16} aria-hidden />
            </button>
          )}
        </div>
        <button type="button" aria-pressed={onlyDrafts} onClick={() => setOnlyDrafts(!onlyDrafts)}>
          有草稿
        </button>
      </div>
      {state === 'loading' && <p role="status">正在读取会话…</p>}
      {state === 'ready' && !kept.length && (
        <p role="status">{needle || onlyDrafts ? '没有符合条件的会话' : '还没有对话记录'}</p>
      )}
      {kept.map((item) => {
        const local = item.active.runtime.backend === 'pa';
        const legacy = item.active.origin === 'server' && item.active.runtime.backend === 'pi';
        const Icon = local || legacy ? MessageCircle : Laptop;
        const info = [
          notes(item.id),
          local && receiptIds.has(item.active.nativeId) ? '消息待处理' : '',
          local ? '星屿对话' : legacy ? '旧对话 · 只读' : '需打开完整对话',
          suffix.get(item.id) ? '编号 ' + suffix.get(item.id) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <button
            type="button"
            className="pa-room-row"
            key={item.id}
            aria-pressed={item.id === selected}
            onClick={() => choose(item.id)}
            disabled={!!blocked || state !== 'ready'}
          >
            <Icon size={18} strokeWidth={1.75} aria-hidden />
            <span>
              <strong>{item.title || '未命名对话'}</strong>
              <small>{info}</small>
            </span>
            {item.id === selected && <Check size={16} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
