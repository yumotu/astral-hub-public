import { useMemo, useRef, useState } from 'react';
import { Copy, Download, X } from 'lucide-react';
import { treeRows } from './ExploreTreeRail';
import { collectionMarkdown, suggestedInsight, type Destination, type Receipt } from './collection';
import { RELATION_LABELS, type Conversation, type Highlight } from './explore-types';

type Props = {
  cards: Conversation[];
  highlights: Highlight[];
  activeId: string;
  online: boolean;
  busy: boolean;
  onClose: () => void;
  onSync: (
    target: Destination,
    cards: Conversation[],
    text: string,
    retryOf?: string,
    checkId?: string,
  ) => Promise<Receipt>;
};

const labels = { memory: '同步到账号记忆', lesson: '加入学习复习队列' };
const results = {
  saved: '记忆已保存',
  generating: '学习已入队，正在生成。可前往学习页查看进度。',
  ready: '讲义和练习已生成',
  error: '学习生成失败。再次生成会新建任务并使用模型额度。',
};
type Outcome = { receipt?: Receipt; error?: string; retryOf?: string };

export function CollectionDrawer({
  cards,
  highlights,
  activeId,
  online,
  busy,
  onClose,
  onSync,
}: Props) {
  const rows = useMemo(() => treeRows(cards), [cards]);
  const [ids, setIds] = useState(() => new Set([activeId]));
  const selected = useMemo(
    () => rows.map((row) => row.card).filter((card) => ids.has(card.id)),
    [rows, ids],
  );
  const [edited, setEdited] = useState<string>();
  const [localMessage, setLocalMessage] = useState('');
  const [memory, setMemory] = useState(false);
  const [lesson, setLesson] = useState(false);
  const [outcomes, setOutcomes] = useState<Partial<Record<Destination, Outcome>>>({});
  const [pending, setPending] = useState<Destination>();
  const lock = useRef(false);
  const suggested = useMemo(() => suggestedInsight(selected, highlights), [selected, highlights]);
  const insight = edited ?? suggested;
  const length = insight.trim().length;
  const missing = selected.length !== ids.size;
  const invalid = missing || !selected.length || length > 2000 || length < (lesson ? 2 : 1);
  const targets: Destination[] = [];
  if (memory && !outcomes.memory?.receipt) targets.push('memory');
  if (lesson && (!outcomes.lesson?.receipt || outcomes.lesson.receipt.status === 'error'))
    targets.push('lesson');
  const disabled = invalid || !targets.length || !online || busy || !!pending;

  function select(next: Set<string>) {
    setIds(next);
    setEdited(undefined);
    setLocalMessage('');
    setOutcomes({});
  }

  async function exportNotes(copy: boolean) {
    const markdown = collectionMarkdown(selected, highlights);
    try {
      if (copy) {
        await navigator.clipboard.writeText(markdown);
        setLocalMessage('Markdown 已复制');
      } else {
        const link = document.createElement('a');
        const url = URL.createObjectURL(
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
        );
        link.href = url;
        link.download = '探索笔记.md';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
        setLocalMessage('已请求下载 Markdown');
      }
    } catch {
      setLocalMessage(copy ? '无法复制，请允许剪贴板访问或下载文件。' : '无法下载，请尝试复制。');
    }
  }

  async function sync(checkId?: string) {
    if ((checkId ? busy || !online : disabled) || lock.current) return;
    const work: Destination[] = checkId ? ['lesson'] : targets;
    lock.current = true;
    try {
      for (const target of work) {
        setPending(target);
        const previous = outcomes[target];
        const retryOf =
          previous?.receipt?.status === 'error' ? previous.receipt.id : previous?.retryOf;
        try {
          const receipt = await onSync(target, selected, insight, retryOf, checkId);
          setOutcomes((current) => ({ ...current, [target]: { receipt, retryOf } }));
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          setOutcomes((current) => ({
            ...current,
            [target]: {
              retryOf,
              receipt: checkId ? previous?.receipt : undefined,
              error: error instanceof Error ? error.message : '未确认结果，请重试。',
            },
          }));
        }
      }
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  return (
    <section className="explore-collection">
      <div className="explore-dialog-heading">
        <h2>整理与沉淀</h2>
        <button
          className="explore-icon"
          type="button"
          aria-label="关闭整理与沉淀"
          disabled={!!pending}
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </div>
      <div className="explore-dialog-form">
        <div className="explore-collection-row">
          <strong>
            知识树 · 已选 {selected.length} / {rows.length}
          </strong>
          <button
            className="explore-button"
            type="button"
            disabled={!!pending}
            onClick={() =>
              select(new Set(selected.length === rows.length ? [] : cards.map((card) => card.id)))
            }
          >
            {selected.length === rows.length ? '清空选择' : '全选'}
          </button>
        </div>
        <div className="explore-pick" role="group" aria-label="选择导出卡片">
          {rows.map(({ card, depth, location }) => (
            <label
              className="explore-check"
              key={card.id}
              style={{ paddingInlineStart: Math.min(depth, 5) * 14 + 8 }}
            >
              <input
                type="checkbox"
                checked={ids.has(card.id)}
                disabled={!!pending}
                onChange={() => {
                  const next = new Set(ids);
                  if (next.has(card.id)) next.delete(card.id);
                  else next.add(card.id);
                  select(next);
                }}
              />
              <span>
                {card.title}
                {location && <small className="explore-location">{location}</small>}
              </span>
              <small>{RELATION_LABELS[card.relation]}</small>
            </label>
          ))}
        </div>
        {missing && (
          <p className="explore-error" role="alert">
            已选卡片发生变化，请重新勾选。
          </p>
        )}
        <small>
          {selected.length
            ? '导出完整原文、引用、卡内对话（含继承轮次）和摘录。'
            : '请至少选择一张卡片。'}
        </small>
        <div className="explore-collection-row">
          <button
            className="explore-button"
            type="button"
            disabled={missing || !selected.length}
            onClick={() => void exportNotes(false)}
          >
            <Download size={15} /> 下载 Markdown
          </button>
          <button
            className="explore-button"
            type="button"
            disabled={missing || !selected.length}
            onClick={() => void exportNotes(true)}
          >
            <Copy size={15} /> 复制 Markdown
          </button>
        </div>
        {localMessage && <p role="status">{localMessage}</p>}
        <label>
          核心洞见
          <textarea
            rows={5}
            value={insight}
            disabled={!selected.length || !!pending}
            placeholder="写下要记住或复习的内容"
            onChange={(event) => {
              setEdited(event.target.value);
              setOutcomes({});
            }}
          />
        </label>
        <small className={invalid && selected.length ? 'explore-error' : ''}>
          {length} / 2,000 ·{' '}
          {length > 2000
            ? '超出同步上限，请精简洞见。'
            : lesson && length < 2
              ? '学习主题至少两个字符。'
              : '仅同步上方文字。'}
          切换勾选卡片会按摘录、最近回答或原文重填洞见。
        </small>
        {(['memory', 'lesson'] as const).map((target) => {
          const outcome = missing ? undefined : outcomes[target];
          return (
            <div key={target}>
              <label className="explore-check">
                <input
                  type="checkbox"
                  disabled={!!pending}
                  checked={target === 'memory' ? memory : lesson}
                  onChange={(event) =>
                    (target === 'memory' ? setMemory : setLesson)(event.target.checked)
                  }
                />
                {labels[target]}
              </label>
              <small>
                {target === 'memory'
                  ? '作为推断保存，供账号后续对话参考。'
                  : '调用系统模型，以洞见为主题生成中级讲义、1 道选择题和 1 道简答题，会消耗模型额度。'}
              </small>
              {outcome?.receipt && <p role="status">{results[outcome.receipt.status]}</p>}
              {outcome?.receipt?.status === 'generating' && (
                <button
                  type="button"
                  className="explore-button"
                  disabled={!online || busy || !!pending}
                  onClick={() => void sync(outcome.receipt?.id)}
                >
                  刷新生成状态
                </button>
              )}
              {outcome?.error && (
                <p className="explore-error" role="alert">
                  {labels[target]}未确认 · {outcome.error}
                </p>
              )}
            </div>
          );
        })}
        {!online && <p role="status">当前离线，仍可复制和下载。联网后再同步。</p>}
        <button
          className="explore-button explore-primary"
          type="button"
          disabled={disabled}
          onClick={() => void sync()}
        >
          {pending
            ? labels[pending] + '中…'
            : lesson && outcomes.lesson?.receipt?.status === 'error'
              ? '新建重试生成'
              : targets.some((target) => outcomes[target]?.error)
                ? '重试未确认项'
                : '确认同步'}
        </button>
      </div>
    </section>
  );
}
