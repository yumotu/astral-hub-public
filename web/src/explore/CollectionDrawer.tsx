import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Copy, Download, NotebookText, X } from 'lucide-react';
import { treeRows } from './ExploreTreeRail';
import {
  prepareCollectionExport,
  suggestedInsight,
  type Destination,
  type Receipt,
} from './collection';
import {
  adoptSuggestion,
  editInsight,
  openableLessonId,
  openableMemoryId,
  outcomeFor,
  recordOutcome,
  selectCards,
  type InsightDraft,
} from './insight-draft';
import { RELATION_LABELS, type Conversation, type Highlight } from './explore-types';

type Props = {
  cards: Conversation[];
  highlights: Highlight[];
  draft: InsightDraft;
  onChange: (draft: InsightDraft) => void;
  onDiscard: () => void;
  onValidate: (insight: string) => Promise<boolean>;
  online: boolean;
  busy: boolean;
  onClose: () => void;
  hasOtherDraft: boolean;
  onOpenLesson?: (id: string) => void;
  onOpenMemory?: (id: string) => void;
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

export function CollectionDrawer({
  cards,
  highlights,
  draft,
  onChange,
  onDiscard,
  onValidate,
  online,
  busy,
  onClose,
  hasOtherDraft,
  onOpenLesson,
  onOpenMemory,
  onSync,
}: Props) {
  const rows = useMemo(() => treeRows(cards), [cards]);
  const { ids, edited, memory, lesson } = draft;
  const [discarding, setDiscarding] = useState(false);
  const [leaving, setLeaving] = useState<{
    draft: InsightDraft;
    target: Destination;
    id: string;
    trigger: HTMLButtonElement;
  }>();
  const selected = useMemo(
    () => rows.map((row) => row.card).filter((card) => ids.has(card.id)),
    [rows, ids],
  );
  const [localMessage, setLocalMessage] = useState('');
  const [pending, setPending] = useState<Destination>();
  const lock = useRef(false);
  const suggested = useMemo(() => suggestedInsight(selected, highlights), [selected, highlights]);
  const insight = edited ?? suggested;
  const length = insight.trim().length;
  const outcomes = {
    memory: memory ? outcomeFor(draft, insight, 'memory') : undefined,
    lesson: lesson ? outcomeFor(draft, insight, 'lesson') : undefined,
  };
  const missing = selected.length !== ids.size;
  const invalid = missing || !selected.length || length > 2000 || length < (lesson ? 2 : 1);
  const targets: Destination[] = [];
  if (memory && !outcomes.memory?.receipt) targets.push('memory');
  if (lesson && (!outcomes.lesson?.receipt || outcomes.lesson.receipt.status === 'error'))
    targets.push('lesson');
  const openIds = {
    memory: missing ? undefined : openableMemoryId(draft, insight),
    lesson: missing ? undefined : openableLessonId(draft, insight),
  };
  const openers = { memory: onOpenMemory, lesson: onOpenLesson };
  const blockOpen = !online || busy || !!pending || discarding;

  function warningFor(target: Destination) {
    if (target === 'lesson' && targets.includes('memory')) return '账号记忆尚未确认保存。';
    if (target === 'memory') {
      if (lesson && !outcomes.lesson?.receipt) return '学习任务尚未确认提交。';
      if (outcomes.lesson?.receipt?.status === 'error') return '学习生成失败，尚未重试。';
      if (draft.attempts.some((entry) => entry.target === 'lesson' && entry.outcome.receipt))
        return '本次整理还有学习回执。';
    }
    return hasOtherDraft ? '还有其他探索输入或整理进度。' : '';
  }

  function openReceipt(target: Destination, trigger?: HTMLButtonElement) {
    const id = openIds[target];
    const open = openers[target];
    if (!id || !open || blockOpen || lock.current) return;
    if (trigger && warningFor(target)) {
      setLeaving({ draft, target, id, trigger });
      return;
    }
    if (!trigger && (leaving?.draft !== draft || leaving.target !== target || leaving.id !== id))
      return;
    open(id);
  }

  const readyId =
    !targets.length && outcomes.lesson?.receipt?.status === 'ready'
      ? outcomes.lesson.receipt.id
      : undefined;
  const disabled =
    invalid || (!targets.length && !readyId) || !online || busy || !!pending || discarding;

  function select(next: Set<string>) {
    onChange(selectCards(draft, next));
    setLocalMessage(
      edited === undefined ? '' : '已保留手写洞见，请核对所选卡片并重新选择同步目标。',
    );
    setDiscarding(false);
  }

  async function sync(checkId?: string) {
    if ((checkId ? busy || !online || invalid || discarding : disabled) || lock.current) return;
    const work: Destination[] = checkId ? ['lesson'] : targets;
    lock.current = true;
    setLeaving(undefined);
    let next = draft;
    setLocalMessage('');
    setPending(work[0]);
    try {
      if (!(await onValidate(insight))) {
        setLocalMessage('卡片或建议已更新，本次未同步。请核对内容并重新选择同步目标。');
        return;
      }
      for (const target of work) {
        setPending(target);
        const previous = outcomes[target];
        const retryOf =
          previous?.receipt?.status === 'error' ? previous.receipt.id : previous?.retryOf;
        try {
          const receipt = await onSync(target, selected, insight, retryOf, checkId);
          next = recordOutcome(next, insight, target, { receipt, retryOf });
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          next = recordOutcome(next, insight, target, {
            retryOf,
            receipt: checkId ? previous?.receipt : undefined,
            error: error instanceof Error ? error.message : '未确认结果，请重试。',
          });
        }
        onChange(next);
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        setLocalMessage('未能核对卡片，本次未同步。请检查连接后重试。');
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
          <small>关闭后可从本卡继续，离开探索或刷新后清除。</small>
          <button
            className="explore-button"
            type="button"
            disabled={!!pending}
            onClick={() => {
              setLeaving(undefined);
              setDiscarding(!discarding);
            }}
          >
            {discarding ? '取消丢弃' : '丢弃本次整理'}
          </button>
        </div>
        {discarding && (
          <div className="explore-collection-row" role="group" aria-label="确认丢弃本次整理">
            <p>将清除本卡的洞见、勾选和回执。已提交的记忆与学习任务会保留。</p>
            <button type="button" className="explore-button" onClick={onDiscard}>
              确认丢弃
            </button>
          </div>
        )}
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
        <MarkdownExport selected={selected} highlights={highlights} missing={missing} />
        <label>
          核心洞见
          <textarea
            rows={5}
            value={insight}
            disabled={!selected.length || !!pending}
            placeholder="写下要记住或复习的内容"
            onChange={(event) => {
              onChange(editInsight(draft, event.target.value));
              setDiscarding(false);
              setLocalMessage('');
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
          {edited === undefined ? '建议随勾选更新。' : '已保留手写内容。'}
        </small>
        {edited !== undefined && suggested && suggested !== edited && (
          <details className="explore-insight-suggestion">
            <summary>查看所选卡片的建议</summary>
            <p tabIndex={0}>{suggested}</p>
            <button
              type="button"
              className="explore-button"
              disabled={!!pending || discarding}
              onClick={() => {
                onChange(adoptSuggestion(draft));
                setLocalMessage('已采用建议，请重新选择同步目标。');
              }}
            >
              采用建议并替换手写内容
            </button>
          </details>
        )}
        {(['memory', 'lesson'] as const).map((target) => {
          const outcome = missing ? undefined : outcomes[target];
          const canOpen = openIds[target] && openers[target];
          const canRefresh = target === 'lesson' && outcome?.receipt?.status === 'generating';
          const Icon = target === 'memory' ? NotebookText : BookOpen;
          return (
            <div key={target}>
              <label className="explore-check">
                <input
                  type="checkbox"
                  disabled={!!pending}
                  checked={target === 'memory' ? memory : lesson}
                  onChange={(event) => {
                    onChange({ ...draft, [target]: event.target.checked });
                    setDiscarding(false);
                    setLocalMessage('');
                  }}
                />
                {labels[target]}
              </label>
              <small>
                {target === 'memory'
                  ? '作为推断保存，供账号后续对话参考。'
                  : '调用系统模型，以洞见为主题生成中级讲义、1 道选择题和 1 道简答题，会消耗模型额度。'}
              </small>
              {outcome?.receipt && <p role="status">{results[outcome.receipt.status]}</p>}
              {(canRefresh || canOpen) && (
                <div className="explore-collection-row">
                  {canRefresh && (
                    <button
                      type="button"
                      className="explore-button"
                      disabled={blockOpen}
                      onClick={() => void sync(outcome.receipt?.id)}
                    >
                      刷新生成状态
                    </button>
                  )}
                  {canOpen && (
                    <button
                      type="button"
                      className="explore-button"
                      disabled={blockOpen}
                      onClick={(event) => openReceipt(target, event.currentTarget)}
                    >
                      <Icon size={15} aria-hidden="true" />
                      {target === 'memory' ? '查看账号回忆' : '查看学习卡'}
                    </button>
                  )}
                </div>
              )}
              {canOpen &&
                leaving?.draft === draft &&
                leaving.target === target &&
                leaving.id === openIds[target] && (
                  <div className="explore-collection-row" role="group" aria-label="离开探索前确认">
                    <p role="alert">
                      {warningFor(target)}
                      离开探索将清除未发送的内容和暂存的整理进度，已提交的内容会保留。
                    </p>
                    <button
                      type="button"
                      className="explore-button"
                      autoFocus
                      onClick={() => {
                        setLeaving(undefined);
                        leaving.trigger.focus();
                      }}
                    >
                      继续整理
                    </button>
                    <button
                      type="button"
                      className="explore-button"
                      disabled={blockOpen}
                      onClick={() => openReceipt(target)}
                    >
                      放弃草稿并查看
                    </button>
                  </div>
                )}
              {outcome?.error && (
                <p className="explore-error" role="alert">
                  {labels[target]}未确认 · {outcome.error}
                </p>
              )}
            </div>
          );
        })}
        {localMessage && <p role="status">{localMessage}</p>}
        {targets.length > 0 && (
          <small>
            待同步至
            {targets
              .map((target) => (target === 'memory' ? '账号记忆' : '学习复习队列'))
              .join('、')}{' '}
            · 已选 {selected.length} 张卡片
          </small>
        )}
        {!online && <p role="status">当前离线，仍可复制和下载。联网后再同步。</p>}
        <button
          className="explore-button explore-primary"
          type="button"
          disabled={disabled}
          onClick={() => void sync(readyId)}
        >
          {pending
            ? pending === 'lesson' && (readyId || outcomes.lesson?.receipt?.status === 'generating')
              ? '查询学习状态中…'
              : labels[pending] + '中…'
            : readyId
              ? '确认同步状态（仅查询学习任务）'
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

// Export controls are local to the open drawer and never modify the insight or sync targets.
const MarkdownExport = memo(function MarkdownExport({
  selected,
  highlights,
  missing,
}: {
  selected: Conversation[];
  highlights: Highlight[];
  missing: boolean;
}) {
  const id = useId();
  const [excerptsOnly, setExcerptsOnly] = useState(false);
  const [preview, setPreview] = useState(false);
  const [message, setMessage] = useState('');
  const [copying, setCopying] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const operation = useRef(0);
  const plan = useMemo(
    () => prepareCollectionExport(selected, highlights, excerptsOnly),
    [selected, highlights, excerptsOnly],
  );
  const disabled = missing || !plan.cardCount;
  useLayoutEffect(() => {
    setMessage('');
    return () => {
      // A clipboard permission prompt can outlive the selection or drawer.
      operation.current++;
    };
  }, [plan, missing]);

  async function exportNotes(copy: boolean) {
    if (disabled || (copy && copying)) return;
    const current = ++operation.current;
    setMessage('');
    try {
      const markdown = plan.markdown();
      if (!markdown) return;
      if (copy) {
        setCopying(plan.filename);
        await navigator.clipboard.writeText(markdown);
        if (current === operation.current) setMessage('Markdown 已复制');
      } else {
        const link = document.createElement('a');
        const url = URL.createObjectURL(
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
        );
        link.href = url;
        link.download = plan.filename;
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
        link.click();
        setMessage('已请求下载 Markdown');
      }
    } catch {
      if (current === operation.current)
        setMessage(copy ? '无法复制，请允许剪贴板访问或下载文件。' : '无法下载，请尝试复制。');
    } finally {
      if (copy) setCopying('');
    }
  }

  return (
    <div
      className="explore-export"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && preview && !disabled) {
          event.preventDefault();
          event.stopPropagation();
          setPreview(false);
          toggle.current?.focus();
        }
      }}
    >
      <div className="explore-collection-row">
        <div className="explore-export-modes" role="radiogroup" aria-label="Markdown 导出范围">
          <label className="explore-check">
            <input
              type="radio"
              name={id}
              checked={!excerptsOnly}
              onChange={() => setExcerptsOnly(false)}
            />
            完整笔记
          </label>
          <label className="explore-check">
            <input
              type="radio"
              name={id}
              checked={excerptsOnly}
              onChange={() => setExcerptsOnly(true)}
            />
            仅摘录
          </label>
        </div>
        <button
          type="button"
          ref={toggle}
          className="explore-button"
          disabled={disabled}
          aria-expanded={preview && !disabled}
          aria-controls={preview && !disabled ? id : undefined}
          aria-label={preview && !disabled ? '收起 Markdown 预览' : '预览 Markdown'}
          onClick={() => setPreview(!preview)}
        >
          {preview && !disabled ? '收起' : '预览'}
        </button>
      </div>
      <small aria-live="polite">
        {missing ? (
          '请重新勾选后再导出。'
        ) : !selected.length ? (
          '请至少选择一张卡片。'
        ) : !excerptsOnly ? (
          '导出卡名、完整原文、引用、卡内对话（含继承轮次）和摘录。'
        ) : !plan.cardCount ? (
          '所选卡片暂无摘录。可先划词加入待消化，或改选其他卡片。'
        ) : (
          <>
            共 {plan.excerptCount} 条摘录，按知识树顺序给 {plan.cardCount}{' '}
            张有摘录的卡片编号。不含卡名、原文、锚点和对话（含继承轮次）。
          </>
        )}
      </small>
      {preview && !disabled && (
        <pre id={id} tabIndex={0} role="region" aria-label="Markdown 预览">
          {plan.markdown()}
        </pre>
      )}
      <div className="explore-collection-row">
        <button
          className="explore-button"
          type="button"
          disabled={disabled}
          onClick={() => void exportNotes(false)}
        >
          <Download size={15} /> 下载 Markdown
        </button>
        <button
          className="explore-button"
          type="button"
          disabled={disabled || !!copying}
          onClick={() => void exportNotes(true)}
        >
          <Copy size={15} /> 复制 Markdown
        </button>
      </div>
      {copying && <small role="status">正在复制《{copying}》，请等待剪贴板响应。</small>}
      {message && <small role="status">{message}</small>}
    </div>
  );
});
