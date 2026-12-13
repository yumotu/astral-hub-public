import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { filterMinutes, type materialIndex } from './pa-materials';
import type { FocusItem } from './pa-planning';
import './pa-material-focus.css';

type Minute = ReturnType<typeof materialIndex>['minutes'][number];
type Choice = FocusItem & { id: string };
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
  const [error, warn] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const rows = group === 'pins' ? minutes.filter((m) => pins.includes(m.id)) : minutes;
  const list = filterMinutes(rows, query);
  const { items, day } = draft;
  const total = items.reduce((sum, item) => sum + item.cost, 0);
  const missing = items.some((item) => !minutes.some((m) => m.id === item.id));
  const incomplete = items.some((item) => !item.title.trim());
  const hidden = items.filter((item) => !list.some((m) => m.id === item.id)).length;
  function update(next: FocusDraft) {
    warn('');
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
    heading.current?.focus({ preventScroll: true });
    heading.current?.parentElement?.scrollTo(0, 0);
  }, [step]);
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
    if (pending || planBusy || !available || missing || incomplete || !items.length) return;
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
      if (focusDrafts.get(room) === draft) {
        focusDrafts.delete(room);
        if (heading.current?.isConnected) onPreview();
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : '暂时无法规划，请稍后重试。');
    } finally {
      submit(false);
    }
  }
  const turn = (id: string) => minutes.find((m) => m.id === id);
  return (
    <section className="pa-focus" aria-label="从资料安排时间">
      <div className="pa-focus-body" ref={body}>
        <h3 ref={heading} tabIndex={-1}>
          {step === 'pick' ? '选择要安排的事项' : step === 'edit' ? '安排时间' : '放弃安排草稿？'}
        </h3>
        {step === 'pick' ? (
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
              {items.length === 3 ? '已选满 3 项，取消一项后可换选。' : '最多选 3 项，可跨组选择。'}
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
            <p>只将日期、短标题和时长保存到时间方案。预览不写入日程。</p>
            {items.map((item, index) => {
              const prefix = '第 ' + (index + 1) + ' 项';
              return (
                <div className="pa-focus-field" key={item.id}>
                  <small>
                    {index + 1} · {turn(item.id)?.question ?? '原文尚未加载'}
                  </small>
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
              <button type="button" onClick={back} disabled={pending}>
                <ArrowLeft size={16} aria-hidden />
                重新选择
              </button>
              <button type="button" onClick={() => setStep('discard')} disabled={pending}>
                放弃草稿
              </button>
            </div>
          </>
        )}
      </div>
      <div className="pa-focus-actions">
        {step === 'edit' &&
          (missing ? (
            <p role="alert">请先返回资料加载原文，或重新选择。</p>
          ) : !available ? (
            <p role="status">连接后可预览，草稿已保留。</p>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : null)}
        {step === 'discard' ? (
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
              disabled={pending || planBusy || !available || incomplete || missing}
            >
              {pending ? '正在核对…' : '预览安排'}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
