import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { filterMinutes, type materialIndex } from './pa-materials';
import type { FocusItem } from './pa-planning';
import type { usePaConversationHistory } from './pa-conversation-history';
import './pa-material-focus.css';

type Minute = ReturnType<typeof materialIndex>['minutes'][number];
type Choice = FocusItem & { id: string };
type Recover = ReturnType<typeof usePaConversationHistory>['recover'];
type Lookup = Awaited<ReturnType<Recover>> | 'reading';
export type FocusDraft = { day: '今天' | '明天'; items: Choice[] };
export type FocusProps = {
  focusDrafts: Map<string, FocusDraft>;
  planBusy: boolean;
  backStep: RefObject<null | (() => void)>;
  onPlan: (goal: string, focus: FocusItem[]) => Promise<boolean>;
  onPreview: () => void;
};

function labelOf(m: Minute) {
  const line = m.question.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const text = Array.from(line);
  return text.length > 28 ? text.slice(0, 27).join('') + '…' : line;
}

export function PaMaterialFocus({
  focusDrafts,
  room,
  source,
  minutes,
  pins,
  available,
  allRead,
  loading,
  recover,
  planBusy,
  onPlan,
  onPreview,
  onBack,
  backStep,
}: FocusProps & {
  room: string;
  source: 'notes' | 'pins';
  minutes: Minute[];
  pins: string[];
  available: boolean;
  allRead: boolean;
  loading: boolean;
  recover: Recover;
  onBack: () => void;
}) {
  const [group, setGroup] = useState(source);
  const [step, setStep] = useState<'pick' | 'edit' | 'discard'>(
    focusDrafts.has(room) ? 'edit' : 'pick',
  );
  const [draft, setDraft] = useState<FocusDraft>(
    () => focusDrafts.get(room) ?? { day: '明天', items: [] },
  );
  const [query, search] = useState('');
  const [pending, submit] = useState(false);
  const [retained, setRetained] = useState(false);
  const [error, warn] = useState('');
  const [progress, setProgress] = useState<Lookup>();
  const [page, setPage] = useState(0);
  const [removing, setRemoving] = useState<string>();
  const lookup = useRef<AbortController | null>(null);
  const previewActive = useRef(false);
  const restore = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const rows = group === 'pins' ? minutes.filter((m) => pins.includes(m.id)) : minutes;
  const list = filterMinutes(rows, query);
  const { items, day } = draft;
  const total = items.reduce((sum, item) => sum + item.cost, 0);
  const absent = items.filter((item) => !minutes.some((m) => m.id === item.id));
  const missing = absent.length > 0;
  const incomplete = items.some((item) => !item.title.trim());
  const hidden = items.filter((item) => !list.some((m) => m.id === item.id)).length;
  const reading = progress === 'reading';
  useLayoutEffect(
    () => () => {
      lookup.current?.abort();
      previewActive.current = false;
    },
    [],
  );
  function stop() {
    lookup.current?.abort();
    lookup.current = null;
    setProgress('stopped');
  }
  async function resume() {
    if (loading || !available || !missing || allRead || lookup.current) return;
    const ctrl = new AbortController();
    lookup.current = ctrl;
    setProgress('reading');
    try {
      const result = await recover(
        absent.map((i) => i.id),
        ctrl.signal,
        setPage,
      );
      if (!ctrl.signal.aborted) setProgress(result);
    } catch {
      if (!ctrl.signal.aborted) setProgress('failed');
    } finally {
      if (lookup.current === ctrl) lookup.current = null;
    }
  }
  function keep() {
    restore.current = removing;
    setRemoving(undefined);
  }
  function removeOne() {
    if (!allRead || !absent.some((i) => i.id === removing)) return;
    const next = items.filter((i) => i.id !== removing);
    update({ ...draft, items: next });
    setRemoving(undefined);
    if (!next.length) setStep('pick');
    heading.current?.focus();
  }
  function update(next: FocusDraft) {
    warn('');
    setRetained(false);
    setDraft(next);
    if (next.items.length) focusDrafts.set(room, next);
    else focusDrafts.delete(room);
  }
  function toggle(m: Minute) {
    const found = items.some((i) => i.id === m.id);
    if (!found && items.length >= 3) return;
    update({
      ...draft,
      items: found
        ? items.filter((i) => i.id !== m.id)
        : [...items, { id: m.id, title: labelOf(m), cost: 15 }],
    });
  }
  function edit(row: Choice, patch: Partial<FocusItem>) {
    update({ ...draft, items: items.map((i) => (i === row ? { ...i, ...patch } : i)) });
  }
  function back() {
    if (removing) return keep();
    if (reading) return stop();
    if (previewActive.current) {
      previewActive.current = false;
      setRetained(true);
      return;
    }
    if (step === 'discard') setStep('edit');
    else if (step === 'edit') setStep('pick');
    else onBack();
  }
  useLayoutEffect(() => {
    backStep.current = back;
    return () => {
      backStep.current = null;
    };
  });
  useLayoutEffect(() => {
    if (restore.current) {
      const target = body.current?.querySelector<HTMLButtonElement>('[data-restore-focus]');
      restore.current = undefined;
      if (target) {
        target.focus();
        return;
      }
    }
    heading.current?.focus({ preventScroll: true });
    heading.current?.parentElement?.scrollTo(0, 0);
  }, [step, removing]);
  useLayoutEffect(() => {
    const view = body.current;
    if (!view) return;
    // Scroll this column only, including when the keyboard resizes an
    // already focused field. Never move the conversation behind the sheet.
    const reveal = () => {
      const el = document.activeElement;
      if (!el || !view.contains(el) || !el.matches('input,select,button')) return;
      const area = view.getBoundingClientRect();
      const field = el.getBoundingClientRect();
      if (field.top < area.top + 8 || field.bottom > area.bottom - 8)
        view.scrollTop += (field.top + field.bottom - area.top - area.bottom) / 2;
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(view);
    view.addEventListener('focusin', reveal);
    return () => {
      resize.disconnect();
      view.removeEventListener('focusin', reveal);
    };
  }, []);
  async function preview() {
    if (pending || planBusy || !available || missing || reading || incomplete || !items.length)
      return;
    previewActive.current = true;
    setRetained(false);
    submit(true);
    warn('');
    try {
      const ok = await onPlan(
        day + '全天，安排选中的 ' + items.length + ' 项对话资料',
        items.map((i) => ({ title: i.title.trim(), cost: i.cost })),
      );
      if (!ok) {
        warn('暂未取得方案。草稿已保留，可以重试。');
        return;
      }
      // A late response cannot clear a newer edit or close a different drawer.
      if (previewActive.current && focusDrafts.get(room) === draft) {
        focusDrafts.delete(room);
        if (heading.current?.isConnected) onPreview();
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : '暂时无法规划，请稍后重试。');
    } finally {
      previewActive.current = false;
      submit(false);
    }
  }
  const turn = (id: string) => minutes.find((m) => m.id === id);
  return (
    <section className="pa-focus" aria-label="从资料安排时间">
      <div className="pa-focus-body" ref={body}>
        <h3 ref={heading} tabIndex={-1}>
          {removing
            ? '移除这一项？'
            : step === 'pick'
              ? '选择要安排的事项'
              : step === 'edit'
                ? '安排时间'
                : '放弃安排草稿？'}
        </h3>
        {removing ? (
          <>
            <p>
              只从本次安排移除「{items.find((i) => i.id === removing)?.title || '未命名事项'}
              」，保留原文和书签。
            </p>
          </>
        ) : step === 'pick' ? (
          <>
            <div className="pa-focus-options" role="group" aria-label="资料来源">
              {(['notes', 'pins'] as const).map((g) => (
                <button
                  type="button"
                  key={g}
                  aria-pressed={group === g}
                  onClick={() => {
                    setGroup(g);
                    search('');
                  }}
                >
                  {g === 'notes' ? '对话纪要' : '重点备忘录'}
                </button>
              ))}
            </div>
            {(rows.length >= 8 || query) && (
              <input
                type="search"
                value={query}
                aria-label="查找待安排事项"
                placeholder="查找已加载的内容"
                onChange={(e) => search(e.target.value)}
              />
            )}
            <p role="status">
              {missing
                ? '还有 ' + absent.length + ' 项待找回，点下一步核对。'
                : items.length === 3
                  ? '已选满 3 项，取消一项后可换选。'
                  : '最多选 3 项，可跨组选择。'}
              {hidden > 0 && '另有 ' + hidden + ' 项已选。'}
            </p>
            {!list.length && (
              <p>{query ? '没有匹配的内容。' : '没有已加载的备忘，试试对话纪要。'}</p>
            )}
            {list.map((m) => {
              const selected = items.some((i) => i.id === m.id);
              return (
                <label className="pa-focus-row" key={m.id}>
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={!selected && items.length === 3}
                    onChange={() => toggle(m)}
                    aria-label={m.question}
                  />
                  <span>
                    <strong>{m.question}</strong>
                    <small>{m.excerpt}</small>
                  </span>
                </label>
              );
            })}
          </>
        ) : step === 'discard' ? (
          <p>只清除所选事项和修改，保留原文与书签。</p>
        ) : (
          <>
            <div className="pa-focus-options" role="group" aria-label="安排日期">
              {(['今天', '明天'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={day === d}
                  disabled={pending}
                  onClick={() => update({ ...draft, day: d })}
                >
                  {d}
                </button>
              ))}
            </div>
            {missing ? (
              <div className="pa-focus-recover">
                <div role="status">
                  {allRead
                    ? '已查到最早，仍有 ' + absent.length + ' 项未找到。'
                    : reading
                      ? '正在查找原文 · 第 ' + page + '/5 页'
                      : progress === 'failed'
                        ? '读取失败，已找回的内容仍在。'
                        : progress === 'limit'
                          ? '已查 5 页，仍有 ' + absent.length + ' 项待找回。'
                          : progress === 'stopped'
                            ? '已停止，保留查找进度。'
                            : '已选 ' + items.length + '/3 · ' + absent.length + ' 项待找回'}
                </div>
                {reading ? (
                  <button type="button" onClick={stop}>
                    停止查找
                  </button>
                ) : (
                  !allRead && (
                    <button type="button" disabled={!available || loading} onClick={resume}>
                      {progress === 'failed'
                        ? '重试找回'
                        : progress === 'limit' || progress === 'stopped'
                          ? '继续查找'
                          : '找回原文 · 最多 5 页'}
                    </button>
                  )
                )}
              </div>
            ) : (
              <p>只将日期、短标题和时长保存到时间方案。预览不写入日程。</p>
            )}
            {items.map((item, index) => {
              const prefix = '第 ' + (index + 1) + ' 项';
              return (
                <div className="pa-focus-field" key={item.id}>
                  {!turn(item.id) && allRead ? (
                    <div className="pa-material-line">
                      <small>{index + 1} · 原文不可用</small>
                      <button
                        type="button"
                        data-restore-focus={restore.current === item.id || undefined}
                        onClick={() => setRemoving(item.id)}
                      >
                        从安排移除
                      </button>
                    </div>
                  ) : (
                    <small>
                      {index + 1} · {turn(item.id)?.question ?? '原文尚未加载'}
                    </small>
                  )}
                  <input
                    type="text"
                    value={item.title}
                    aria-label={prefix + '短标题'}
                    maxLength={80}
                    disabled={pending}
                    enterKeyHint="done"
                    placeholder="填写短标题"
                    onChange={(e) => edit(item, { title: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                    }}
                  />
                  <label>
                    <select
                      value={item.cost}
                      aria-label={prefix + '时长'}
                      disabled={pending}
                      onChange={(e) => edit(item, { cost: Number(e.target.value) })}
                    >
                      {[5, 10, 15, 20, 25, 30, 45, 60, 90, 120].map((n) => (
                        <option key={n} value={n}>
                          {n} 分钟
                        </option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden size={16} />
                  </label>
                </div>
              );
            })}
            <div className="pa-material-line">
              <button type="button" onClick={back} disabled={pending || reading}>
                <ArrowLeft size={16} aria-hidden />
                重新选择
              </button>
              <button
                type="button"
                onClick={() => setStep('discard')}
                disabled={pending || reading}
              >
                放弃草稿
              </button>
            </div>
          </>
        )}
      </div>
      <div className="pa-focus-actions">
        {step === 'edit' &&
          !removing &&
          (missing ? (
            <p role="status">
              {!available
                ? '连接后可找回原文。'
                : allRead
                  ? '移除不可用项后可预览。'
                  : '原文未找齐，暂不能预览。'}
            </p>
          ) : !available ? (
            <p role="status">连接后可预览，草稿已保留。</p>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : retained ? (
            <p role="status">草稿已保留。{pending ? '正在核对方案…' : '可在活动中查看方案。'}</p>
          ) : null)}
        {removing ? (
          <>
            <button type="button" onClick={keep}>
              取消
            </button>
            <button type="button" disabled={!allRead} onClick={removeOne}>
              确认移除
            </button>
          </>
        ) : step === 'discard' ? (
          <>
            <button type="button" onClick={back}>
              继续编辑
            </button>
            <button
              type="button"
              onClick={() => {
                focusDrafts.delete(room);
                onBack();
              }}
            >
              确认放弃
            </button>
          </>
        ) : step === 'pick' ? (
          <>
            <button type="button" onClick={onBack}>
              返回资料
            </button>
            <button
              className="pa-focus-next"
              type="button"
              disabled={!items.length}
              onClick={() => setStep('edit')}
            >
              下一步 · {items.length}/3
            </button>
          </>
        ) : (
          <>
            <span role="status">{incomplete ? '请补全标题' : '共 ' + total + ' 分钟'}</span>
            <button
              type="button"
              className="pa-focus-next"
              onClick={preview}
              disabled={pending || planBusy || !available || incomplete || missing || reading}
            >
              {pending ? '正在核对…' : '预览安排'}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
