import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronRight, Copy, Download } from 'lucide-react';
import type { PiTurn } from './types';
import {
  composeExcerpts,
  excerptLabel,
  turnExcerpts,
  type Excerpt,
  type ExcerptSelection,
} from './pa-excerpts';
import './pa-excerpts.css';

type Props = {
  source: 'notes' | 'pins';
  matches?: Set<string>;
  turns: PiTurn[];
  pins: string[];
  picked: ExcerptSelection;
  change: (next: ExcerptSelection) => void;
  backStep: RefObject<null | (() => void)>;
  onBack: () => void;
};

function Entry({
  turn,
  position,
  initial,
  picked,
  count,
  toggle,
}: {
  turn: PiTurn;
  position: number;
  initial: boolean;
  picked: ExcerptSelection;
  count: number;
  toggle: (phrase: Excerpt) => void;
}) {
  const [open, expand] = useState(initial);
  const label = excerptLabel(turn, position);
  const lines = useMemo(() => (open ? turnExcerpts(turn) : []), [open, turn]);
  return (
    <details open={open} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        <span>
          <small>
            {label}
            {count > 0 && ' · 已选 ' + count + ' 句'}
          </small>
          <strong>{turn.input?.trim() || '附件消息'}</strong>
        </span>
        <ChevronRight size={16} aria-hidden />
      </summary>
      {lines.map((line, i) => {
        const name =
          line.role === 'question'
            ? '提问'
            : '回答 · 第 ' + (i + (lines[0].role === 'question' ? 0 : 1)) + ' 句';
        return (
          <label key={line.key} className="pa-focus-row">
            <input
              type="checkbox"
              checked={picked.has(line.key)}
              onChange={() => toggle(line)}
              aria-label={label + ' ' + name + ' ' + line.text}
            />
            <span>
              <small>{name}</small>
              {line.text}
            </span>
          </label>
        );
      })}
    </details>
  );
}

export default function PaExcerpts({
  source,
  matches,
  turns,
  pins,
  picked,
  change,
  backStep,
  onBack,
}: Props) {
  const [group, setGroup] = useState(source);
  const [expanded, expand] = useState(false);
  const [preview, showPreview] = useState(false);
  const [clearing, clear] = useState(false);
  const [message, report] = useState('');
  const [copying, setCopying] = useState(false);
  const ticket = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const saved = useRef(0);
  const previewButton = useRef<HTMLButtonElement>(null);
  const invalidButton = useRef<HTMLButtonElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const current = useMemo(() => composeExcerpts(turns, picked), [turns, picked]);
  const invalid = current.stale.size > 0;
  const visiblePreview = preview && !invalid;
  const filter = !expanded && group === source ? matches : undefined;
  const active = new Map([...picked].filter(([key]) => !current.stale.has(key)));
  const counts = new Map<string, number>();
  for (const { source } of active.values()) counts.set(source.id, (counts.get(source.id) ?? 0) + 1);
  const rows = turns
    .map((turn, i) => ({ turn, position: i + 1 }))
    .filter(
      ({ turn }) =>
        (turn.input?.trim() || turn.output?.trim()) &&
        (group === 'notes' || pins.includes(turn.id)) &&
        (!filter || filter.has(turn.id)),
    )
    .reverse();

  function back() {
    if (clearing) {
      clear(false);
      return;
    }
    if (!visiblePreview) return onBack();
    showPreview(false);
  }
  useLayoutEffect(() => {
    backStep.current = back;
    return () => {
      backStep.current = null;
    };
  });
  useLayoutEffect(() => {
    if (invalid) {
      showPreview(false);
      clear(false);
      invalidButton.current?.focus();
    }
  }, [invalid]);
  useLayoutEffect(() => {
    report('');
    setCopying(false);
    return () => {
      ticket.current++;
    };
  }, [visiblePreview, current.text]);
  useLayoutEffect(() => {
    if (invalid) return;
    const view = body.current;
    if (!view) return;
    if (visiblePreview || !saved.current) heading.current?.focus({ preventScroll: true });
    else previewButton.current?.focus({ preventScroll: true });
    view.scrollTop = visiblePreview ? 0 : saved.current;
  }, [visiblePreview, invalid]);
  useLayoutEffect(() => {
    if (clearing) cancel.current?.focus();
    else if (document.activeElement === document.body) clearButton.current?.focus();
  }, [clearing]);
  function toggle(line: Excerpt) {
    clear(false);
    const next = new Map(picked);
    if (active.has(line.key)) next.delete(line.key);
    else next.set(line.key, line);
    change(next);
  }
  async function copy() {
    if (!visiblePreview || !current.text || copying) return;
    const instance = ++ticket.current;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(current.text);
      if (instance === ticket.current) report('已复制到剪贴板。');
    } catch {
      if (instance === ticket.current) report('未能复制，可手动选择上方文字或下载。');
    } finally {
      if (instance === ticket.current) setCopying(false);
    }
  }
  function download() {
    if (!visiblePreview || !current.text || copying) return;
    try {
      const link = document.createElement('a');
      const url = URL.createObjectURL(
        new Blob([current.text], { type: 'text/plain;charset=utf-8' }),
      );
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      link.href = url;
      link.download = '星屿摘记.txt';
      link.click();
      report('已请求下载，请在浏览器中核对。');
    } catch {
      report('未能请求下载，请重试或复制。');
    }
  }

  return (
    <section className="pa-focus pa-excerpts" aria-label="整理摘记">
      <div className="pa-focus-body" ref={body}>
        <div className="pa-material-line">
          <h3 tabIndex={-1} ref={heading}>
            {visiblePreview ? '摘记预览' : '整理摘记'}
          </h3>
          <button type="button" onClick={back}>
            {visiblePreview ? '返回选句' : '收起'}
          </button>
        </div>
        {visiblePreview && (
          <>
            <p>
              {current.count} 轮 · {picked.size} 句，按原对话顺序排列
            </p>
            <pre>{current.text}</pre>
          </>
        )}
        <div hidden={visiblePreview}>
          <div role="group" aria-label="选择来源" className="pa-focus-options">
            {(['notes', 'pins'] as const).map((tab) => (
              <button
                type="button"
                key={tab}
                aria-pressed={group === tab}
                onClick={() => setGroup(tab)}
              >
                {tab === 'notes' ? '对话纪要' : '重点备忘录'}
              </button>
            ))}
          </div>
          {invalid && (
            <div className="pa-focus-recover">
              <p role="alert">
                {current.stale.size} 句原文已变化或不可用，暂停导出。其余选择会保留。
              </p>
              <button type="button" ref={invalidButton} onClick={() => change(active)}>
                移除失效选择
              </button>
            </div>
          )}
          {filter && (
            <div className="pa-material-line">
              <small role="status">已匹配 {rows.length} 轮</small>
              <button
                type="button"
                onClick={() => {
                  expand(true);
                  heading.current?.focus();
                }}
              >
                查看全部
              </button>
            </div>
          )}
          {rows.length ? (
            <p>勾选原句，切换对话后清空。</p>
          ) : filter ? (
            <p>没有匹配的问答。</p>
          ) : (
            <p>{group === 'pins' ? '暂无备忘，可从对话纪要选句。' : '还没有可摘录的问答。'}</p>
          )}
          {rows.map(({ turn, position }, i) => (
            <Entry
              key={turn.id}
              turn={turn}
              position={position}
              initial={i === 0}
              picked={active}
              count={counts.get(turn.id) ?? 0}
              toggle={toggle}
            />
          ))}
        </div>
      </div>
      <div className="pa-focus-actions">
        {visiblePreview ? (
          <>
            <p role="status">
              {message || '仅在本机整理。复制或下载后，收回原文不会删除已导出的副本。'}
            </p>
            <button type="button" disabled={copying} onClick={copy}>
              <Copy size={16} aria-hidden />
              {copying ? '正在复制' : '复制纯文本'}
            </button>
            <button className="pa-focus-next" type="button" onClick={download} disabled={copying}>
              <Download size={16} aria-hidden />
              下载 .txt
            </button>
          </>
        ) : clearing ? (
          <>
            <p role="status">清空已选的 {picked.size} 句？原文和备忘标记会保留。</p>
            <button type="button" ref={cancel} onClick={() => clear(false)}>
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                change(new Map());
                clear(false);
                heading.current?.focus();
              }}
            >
              确认清空
            </button>
          </>
        ) : (
          <>
            <button
              ref={clearButton}
              type="button"
              disabled={!picked.size}
              onClick={() => clear(true)}
            >
              清空选择
            </button>
            <button
              type="button"
              ref={previewButton}
              className="pa-focus-next"
              disabled={!current.text}
              onClick={() => {
                saved.current = body.current?.scrollTop ?? 0;
                showPreview(true);
              }}
            >
              预览{picked.size > 0 && ' · ' + picked.size + ' 句'}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
