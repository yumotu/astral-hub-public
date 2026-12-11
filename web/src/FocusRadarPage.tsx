import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight, Bookmark, Bot, Check, CircleDot, Inbox, Mail, Pause, Pencil, Play, Plus, Radar, RefreshCw, Radio } from 'lucide-react';
import { api } from './data';
import { createRadarExamples, scanRadarExamples } from './focus-radar-demo';
import type { Settings } from './types';
import './focus-radar.css';

export type FocusRadarSource = 'all' | 'mail' | 'assistant';
export type FocusRadarRule = {
  id: string;
  title: string;
  keywords: string[];
  source: FocusRadarSource;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
};
export type FocusRadarItem = {
  id: string;
  ruleId: string;
  ruleTitle: string;
  source: Exclude<FocusRadarSource, 'all'>;
  title: string;
  summary: string;
  noticeId: string;
  observedAt: string;
  readAt: string | null;
  savedAt: string | null;
  matchedKeyword: string;
  target?: { type: 'mail'; mailbox: string; uid: number; revision: string; uidValidity: string } |
    { type: 'assistant'; conversationId: string; taskId?: string } |
    { type: 'superagent-briefing'; runId: string } | { type: 'superagent-cycle'; runId: string } | null;
};
export type FocusRadarSnapshot = { rules: FocusRadarRule[]; items: FocusRadarItem[] };

type FeedFilter = 'unread' | 'all' | 'saved';
type RuleDraft = { id: string; revision?: number; title: string; keywords: string; source: FocusRadarSource };

const sourceLabels = { all: '全部来源', mail: '邮件', assistant: '助手' };
const sourceIcons = { mail: Mail, assistant: Bot };
const filters: { id: FeedFilter; name: string }[] = [
  { id: 'unread', name: '待处理' },
  { id: 'all', name: '全部动态' },
  { id: 'saved', name: '已收藏' },
];
const empty: FocusRadarSnapshot = { rules: [], items: [] };
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatTime.format(date) : '—';
}
function draftFor(rule?: FocusRadarRule): RuleDraft {
  return rule
    ? { id: rule.id, revision: rule.revision, title: rule.title, keywords: rule.keywords.join('，'), source: rule.source }
    : { id: crypto.randomUUID(), title: '', keywords: '', source: 'all' };
}

function RadarFeedItem({ item, busy, demo, preview, onSave, onRead, onOpen }: {
  item: FocusRadarItem;
  busy: boolean;
  demo: boolean;
  preview: boolean;
  onSave: () => void;
  onRead: () => void;
  onOpen?: () => void;
}) {
  const SourceIcon = sourceIcons[item.source];
  return (
    <li className="focus-radar-item" data-unread={!item.readAt}>
      <span className="focus-radar-source-icon" data-source={item.source}><SourceIcon size={17} aria-hidden="true" /></span>
      <div className="focus-radar-item-content">
        <div className="focus-radar-item-meta">
          <span>{sourceLabels[item.source]}</span>
          <span>{item.ruleTitle}</span>
          <time dateTime={item.observedAt}>{timeLabel(item.observedAt)}</time>
          {!item.readAt && <span className="focus-radar-new">未读</span>}
        </div>
        <h3>{item.title}</h3>
        {item.summary && <p>{item.summary}</p>}
        {item.matchedKeyword && <span className="focus-radar-keyword">命中关键词 · {item.matchedKeyword}</span>}
        <div className="focus-radar-item-actions">
          {onOpen && <button type="button" onClick={onOpen} className="focus-radar-link" aria-expanded={demo ? preview : undefined}>查看来源 <ArrowUpRight size={14} aria-hidden="true" /></button>}
          <button type="button" onClick={onSave} disabled={busy} aria-label={item.savedAt ? '取消收藏' : '收藏'} aria-pressed={!!item.savedAt}>
            <Bookmark size={15} fill={item.savedAt ? 'currentColor' : 'none'} aria-hidden="true" />{item.savedAt ? '已收藏' : '收藏'}
          </button>
          <button type="button" onClick={onRead} disabled={busy}>
            {item.readAt ? <CircleDot size={15} aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            {item.readAt ? '标为未读' : '标为已读'}
          </button>
        </div>
        {demo && preview && (
          <aside className="focus-radar-source-preview" aria-label="演示来源">
            <strong>演示来源 · {sourceLabels[item.source]}</strong>
            <p>{item.summary}</p>
          </aside>
        )}
      </div>
    </li>
  );
}

export function FocusRadarPage({ settings, onOpenSource, onUnreadChange, demo = false, compact = false }: {
  settings: Settings;
  onOpenSource?: (item: FocusRadarItem) => void;
  onUnreadChange?: (count: number) => void;
  demo?: boolean;
  compact?: boolean;
}) {
  const [examples] = useState(() => demo ? createRadarExamples() : null);
  const [snapshot, setSnapshot] = useState<FocusRadarSnapshot>(examples?.initial ?? empty);
  const [filter, setFilter] = useState<FeedFilter>('unread');
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [sourcePreview, setSourcePreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(!demo);
  const [loaded, setLoaded] = useState(demo);
  const [readAttempt, setReadAttempt] = useState(0);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [formError, setFormError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const feedHeading = useId();
  const rulesHeading = useId();
  const keywordHelp = useId();
  const titleInput = useRef<HTMLInputElement | null>(null);
  const mutationLock = useRef(false);
  const mutationVersion = useRef(0);
  const draftId = draft?.id;
  useEffect(() => {
    if (!draftId) return;
    titleInput.current?.focus();
  }, [draftId]);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    let inFlight = false;
    async function read(initial = false) {
      if (inFlight || (!initial && mutationLock.current)) return;
      inFlight = true;
      const currentMutation = mutationVersion.current;
      try {
        const data = await api<FocusRadarSnapshot>(settings, '/focus-radar', undefined, 'GET', false, { signal: controller.signal, fresh: true });
        if (controller.signal.aborted || currentMutation !== mutationVersion.current) return;
        setSnapshot(data);
        setLoaded(true);
        setLoadError('');
      } catch (cause) {
        if (initial && !controller.signal.aborted)
          setLoadError(cause instanceof Error ? cause.message : '读取关注动态失败。');
      } finally {
        inFlight = false;
        if (initial && !controller.signal.aborted) setLoading(false);
      }
    }
    setSnapshot(empty);
    setLoading(true);
    setLoaded(false);
    setLoadError('');
    void read(true);
    const refresh = () => { if (!document.hidden) void read(); };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [demo, settings, readAttempt]);
  const unread = snapshot.items.filter((item) => !item.readAt).length;
  const saved = snapshot.items.filter((item) => item.savedAt).length;
  const enabled = snapshot.rules.filter((rule) => rule.enabled).length;
  const visible = snapshot.items.filter((item) => filter === 'all' || (filter === 'saved' ? !!item.savedAt : !item.readAt));
  const latestCheck = snapshot.rules.reduce((current, rule) => rule.lastCheckedAt && rule.lastCheckedAt > current ? rule.lastCheckedAt : current, '');
  useEffect(() => {
    if (loaded) onUnreadChange?.(unread);
  }, [loaded, onUnreadChange, unread]);

  async function run(action: string, mutate: () => Promise<void>) {
    if (mutationLock.current || loading) return;
    mutationLock.current = true;
    mutationVersion.current++;
    setBusy(action);
    setError('');
    setAnnouncement('');
    try {
      await mutate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作未完成，请重试。');
    } finally {
      setBusy(null);
      mutationLock.current = false;
    }
  }

  function checkUpdates() {
    void run('scan', async () => {
      const next = examples
        ? scanRadarExamples(snapshot, examples.next)
        : await api<FocusRadarSnapshot>(settings, '/focus-radar/scan', {});
      const seen = new Set(snapshot.items.map((item) => item.id));
      const added = next.items.filter((item) => !seen.has(item.id)).length;
      setSnapshot(next);
      setLoaded(true);
      setLoadError('');
      setAnnouncement(added ? `发现 ${added} 条新动态。` : '检查完成，暂无新动态。');
    });
  }

  function saveRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const title = draft.title.trim();
    const keywords = [...new Map(draft.keywords.split(/[,，;；\n]/u).map((word) => word.trim()).filter(Boolean).map((word) => [word.toLowerCase(), word])).values()];
    if (!title || title.length > 80 || !keywords.length || keywords.length > 12 || keywords.some((word) => word.length > 60)) {
      setFormError('请填写 1 至 80 字的名称，以及 1 至 12 个关键词。每个关键词最多 60 字。');
      return;
    }
    const previous = snapshot.rules.find((rule) => rule.id === draft.id);
    const values = { title, keywords, source: draft.source };
    void run('rule', async () => {
      const now = new Date().toISOString();
      const next = demo
        ? previous
          ? { ...previous, ...values, updatedAt: now, revision: previous.revision + 1 }
          : { ...values, id: draft.id, enabled: true, revision: 1, createdAt: now, updatedAt: now, lastCheckedAt: null }
        : (await (draft.revision === undefined
          ? api<{ rule: FocusRadarRule }>(settings, '/focus-radar/rules', { id: draft.id, ...values })
          : api<{ rule: FocusRadarRule }>(settings, '/focus-radar/rules/' + draft.id, { revision: draft.revision, ...values }, 'PATCH'))).rule;
      setSnapshot((old) => ({
        ...old,
        rules: previous ? old.rules.map((rule) => rule.id === next.id ? next : rule) : [next, ...old.rules],
      }));
      setDraft(null);
      setAnnouncement(previous ? '关注规则已更新。' : '关注规则已添加。');
    });
  }

  function toggleRule(rule: FocusRadarRule) {
    void run('rule', async () => {
      const patch = { enabled: !rule.enabled, revision: rule.revision };
      const next = demo
        ? { ...rule, enabled: patch.enabled, revision: rule.revision + 1, updatedAt: new Date().toISOString() }
        : (await api<{ rule: FocusRadarRule }>(settings, '/focus-radar/rules/' + rule.id, patch, 'PATCH')).rule;
      setSnapshot((old) => ({ ...old, rules: old.rules.map((value) => value.id === next.id ? next : value) }));
      setAnnouncement(next.enabled ? '关注规则已启用。' : '关注规则已暂停。');
    });
  }

  function updateItem(item: FocusRadarItem, patch: { read?: boolean; saved?: boolean }) {
    void run('item', async () => {
      const now = new Date().toISOString();
      const next = demo
        ? { ...item, readAt: patch.read === undefined ? item.readAt : patch.read ? now : null, savedAt: patch.saved === undefined ? item.savedAt : patch.saved ? now : null }
        : (await api<{ item: FocusRadarItem }>(settings, '/focus-radar/items/' + item.id, patch, 'PATCH')).item;
      setSnapshot((old) => ({ ...old, items: old.items.map((value) => value.id === next.id ? next : value) }));
      if (patch.saved !== undefined) setAnnouncement(patch.saved ? '动态已收藏。' : '已取消收藏。');
    });
  }

  function editRule(rule?: FocusRadarRule) {
    setFormError('');
    setDraft(draftFor(rule));
  }

  return (
    <section className={`focus-radar${compact ? ' focus-radar-compact' : ''}`} aria-label="关注雷达">
      <header className="focus-radar-header">
        <div className="focus-radar-heading">
          <span className="focus-radar-mark"><Radar size={25} aria-hidden="true" /></span>
          <div>
            <div className="focus-radar-title-row">
              <h1>关注雷达</h1>
              {demo && <span className="focus-radar-demo-tag">演示数据</span>}
            </div>
            <p>{demo ? '按关键词跟进邮件和助手更新。' : '自动跟进符合关键词的邮件和助手更新。'}</p>
          </div>
        </div>
        <button type="button" className="focus-radar-primary" onClick={checkUpdates} disabled={!!busy || loading}>
          <RefreshCw size={16} className={busy === 'scan' ? 'focus-radar-spinning' : undefined} aria-hidden="true" />检查更新
        </button>
      </header>

      <div className="focus-radar-status" aria-label="检查状态">
        <span><Radio size={14} aria-hidden="true" />{loaded ? `${enabled} 条规则启用` : '规则状态待同步'}</span>
        {loaded && <span>{latestCheck ? <>上次检查 <time dateTime={latestCheck}>{timeLabel(latestCheck)}</time></> : '尚未检查'}</span>}
      </div>
      {error && <p className="focus-radar-error" role="alert">{error}</p>}
      <p className="focus-radar-announcement" role="status">{announcement}</p>

      <div className="focus-radar-layout">
        <section className="focus-radar-feed" aria-labelledby={feedHeading}>
          <div className="focus-radar-feed-header">
            <h2 id={feedHeading}>动态</h2>
            <div className="focus-radar-filters" role="group" aria-label="筛选动态">
              {filters.map((entry) => (
                <button type="button" aria-pressed={filter === entry.id} key={entry.id} onClick={() => setFilter(entry.id)}>
                  {entry.name}
                  {entry.id === 'unread' && unread > 0 && <span aria-hidden="true">{unread}</span>}
                  {entry.id === 'saved' && saved > 0 && <span aria-hidden="true">{saved}</span>}
                </button>
              ))}
            </div>
          </div>
          {loading ? <p className="focus-radar-empty" role="status">正在读取关注动态…</p>
            : !loaded ? (
              <div className="focus-radar-empty">
                <strong role="alert">读取关注动态失败{loadError ? `：${loadError}` : '。'}</strong>
                <button className="focus-radar-outline" type="button" disabled={!!busy} onClick={() => setReadAttempt((attempt) => attempt + 1)}>重新读取</button>
              </div>
            )
            : visible.length ? (
              <ul className="focus-radar-items">
                {visible.map((item) => (
                  <RadarFeedItem key={item.id} item={item} busy={!!busy} demo={demo} preview={item.id === sourcePreview}
                    onSave={() => updateItem(item, { saved: !item.savedAt })}
                    onRead={() => updateItem(item, { read: !item.readAt })}
                    onOpen={demo ? () => setSourcePreview((old) => old === item.id ? null : item.id)
                      : item.target && onOpenSource ? () => onOpenSource(item) : undefined}
                  />
                ))}
              </ul>
            ) : (
              <div className="focus-radar-empty">
                <Inbox size={25} aria-hidden="true" />
                <strong>{filter === 'saved' ? '暂无收藏' : filter === 'unread' ? '没有待处理动态' : '暂无匹配动态'}</strong>
                <span>{filter === 'saved' ? '收藏的动态会显示在这里。' : !snapshot.rules.length ? '新增规则后，可以检查符合关键词的更新。' : '匹配的更新会出现在动态列表。'}</span>
              </div>
            )}
        </section>

        <aside className="focus-radar-rules" aria-labelledby={rulesHeading}>
          <div className="focus-radar-rules-header">
            <h2 id={rulesHeading}>关注规则</h2>
            <button className="focus-radar-outline" type="button" onClick={() => editRule()} disabled={!!busy || !loaded || !!draft}>
              <Plus size={15} aria-hidden="true" />新增规则
            </button>
          </div>
          {draft && (
            <form className="focus-radar-form" aria-label={draft.revision ? '编辑关注规则' : '新增关注规则'} onSubmit={saveRule}>
              <label>规则名称<input ref={titleInput} value={draft.title} maxLength={80} required placeholder="例如：项目周报" onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
              <label>关键词
                <textarea aria-label="关键词" aria-describedby={keywordHelp} value={draft.keywords} rows={2} required placeholder="例如：周报，评审" maxLength={732} onChange={(event) => setDraft({ ...draft, keywords: event.target.value })} />
                <small id={keywordHelp}>用逗号或换行分隔，命中任一词即可。</small>
              </label>
              <label>消息来源
                <select value={draft.source} onChange={(event) => setDraft({ ...draft, source: event.target.value as FocusRadarSource })}>
                  {(Object.entries(sourceLabels) as [FocusRadarSource, string][]).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
              {formError && <p className="focus-radar-error" role="alert">{formError}</p>}
              <div className="focus-radar-form-actions">
                <button className="focus-radar-primary" type="submit" disabled={!!busy}>保存规则</button>
                <button className="focus-radar-outline" type="button" disabled={!!busy} onClick={() => setDraft(null)}>取消</button>
              </div>
            </form>
          )}
          {snapshot.rules.length ? <ul className="focus-radar-rule-list">
            {snapshot.rules.map((rule) => (
              <li key={rule.id}>
                <div className="focus-radar-rule-title">
                  <h3>{rule.title}</h3>
                  <span data-enabled={rule.enabled}>{rule.enabled ? '启用' : '暂停'}</span>
                </div>
                <p>{sourceLabels[rule.source]} <span aria-hidden="true">·</span> {rule.keywords.join('、')}</p>
                <div className="focus-radar-rule-actions">
                  <button type="button" onClick={() => editRule(rule)} disabled={!!busy}>
                    <Pencil size={14} aria-hidden="true" />编辑
                  </button>
                  <button type="button" onClick={() => toggleRule(rule)} disabled={!!busy}>
                    {rule.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    {rule.enabled ? '暂停' : '启用'}
                  </button>
                </div>
              </li>
            ))}
          </ul> : !draft && <p className="focus-radar-rules-empty">{loaded ? '暂无关注规则。可按邮件或助手消息设置关键词。' : '关注规则待同步。'}</p>}
        </aside>
      </div>
    </section>
  );
}

const demoSettings: Settings = { url: '', token: '', autoSync: false, remember: false, apiKey: '', model: '', rememberKey: false, aiMode: 'server' };

export function FocusRadarDemo({ compact = false }: { compact?: boolean } = {}) {
  return <FocusRadarPage settings={demoSettings} demo compact={compact} />;
}
