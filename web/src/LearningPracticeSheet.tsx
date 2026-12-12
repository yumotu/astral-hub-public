import { useLayoutEffect, useRef, useState } from 'react';
import { Copy, Download, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import type { Wrong } from './learning-review';
import { practiceMarkdown, practiceQuestions } from './learning-practice-sheet';

export function LearningPracticeSheet({ matches, ready, onClose }: {
  matches: ReadonlySet<Wrong>;
  ready: boolean;
  onClose: () => void;
}) {
  const { questions, skipped } = practiceQuestions(matches);
  const all = () => new Set(questions.map(q => q.key));
  const [selected, setSelected] = useState<Set<string> | null>(all);
  const [message, setMessage] = useState('');
  const [copying, setCopying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const preview = useRef<HTMLTextAreaElement>(null);
  const operation = useRef(0);
  const markdown = ready && selected ? practiceMarkdown(questions, selected) : null;

  useBackLayer(true, onClose, 80);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, []);
  useLayoutEffect(() => {
    // Invalidate the whole selection if any chosen version disappears. Removing
    // a filter later must not bring an old selection or clipboard notice back.
    if (markdown === null) setSelected(null);
    setMessage('');
    setCopying(false);
    return () => { operation.current++; };
  }, [markdown]);

  function selectText() {
    preview.current?.focus();
    preview.current?.select();
  }

  async function copy() {
    if (!markdown || copying) return;
    const current = ++operation.current;
    setMessage('');
    setCopying(true);
    try {
      await navigator.clipboard.writeText(markdown);
      if (current === operation.current) setMessage('已复制 Markdown');
    } catch {
      if (current !== operation.current) return;
      selectText();
      setMessage('无法自动复制。已选中正文，请手动复制。');
    } finally {
      if (current === operation.current) setCopying(false);
    }
  }

  function download() {
    if (!markdown) return;
    try {
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      link.href = url;
      link.download = '错题自测单.md';
      link.click();
      setMessage('已请求下载错题自测单.md');
    } catch {
      setMessage('无法下载，请复制正文。');
    }
  }

  return (
    <section id="learning-practice-sheet" className="page-card learning-card learning-sheet"
      aria-labelledby="learning-sheet-title" onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <div className="learning-sheet-row">
        <h2 id="learning-sheet-title" ref={heading} tabIndex={-1}>错题自测单</h2>
        <button type="button" className="icon-btn" aria-label="关闭自测单" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="learning-note">只选当前筛选中未掌握的题，不含未加载页和答案。</p>
      {skipped > 0 && <p className="learning-note">{skipped} 道题版本不符或内容不完整，已跳过。</p>}
      {!ready ? <p role="status">错题列表待更新，请在读取成功后重新选题。</p>
        : !questions.length ? <p role="status">当前没有可选的未掌握题目。</p>
        : !selected || markdown === null ? (
          <div className="learning-sheet-row">
            <span role="status">筛选或题目已变化，原选择已失效。</span>
            <button type="button" className="secondary" onClick={() => {
              setSelected(all());
              heading.current?.focus();
            }}>重新选题</button>
          </div>
        ) : (
          <>
            <div className="learning-sheet-row">
              <span role="status">已选 {selected.size} / {questions.length} 题</span>
              <button type="button" className="page-link"
                onClick={() => setSelected(selected.size === questions.length ? new Set() : all())}>
                {selected.size === questions.length ? '清空选择' : '全选题目'}
              </button>
            </div>
            <div className="learning-sheet-list" role="group" aria-label="选择自测题目">
              {questions.map((q, index) => (
                <label key={q.key}>
                  <input type="checkbox" checked={selected.has(q.key)} onChange={event => {
                    const changed = new Set(selected);
                    if (event.target.checked) changed.add(q.key);
                    else changed.delete(q.key);
                    setSelected(changed);
                  }} />
                  <span><small>{index + 1} · {q.title}</small><span>{q.prompt}</span></span>
                </label>
              ))}
            </div>
            {markdown ? (
              <>
                <div className="learning-sheet-row">
                  <label htmlFor="learning-sheet-preview">Markdown 预览</label>
                  <button type="button" className="page-link" onClick={selectText}>选中正文</button>
                </div>
                <textarea ref={preview} id="learning-sheet-preview" className="standard-input"
                  readOnly autoComplete="off" spellCheck={false} value={markdown} />
                <div className="learning-sheet-actions">
                  <button type="button" className="secondary" onClick={copy} aria-disabled={copying}>
                    <Copy size={15} aria-hidden="true" />{copying ? '正在复制…' : '复制 Markdown'}
                  </button>
                  <button type="button" className="secondary" onClick={download}>
                    <Download size={15} aria-hidden="true" />下载 .md
                  </button>
                </div>
                <span role="status">{message}</span>
              </>
            ) : <p role="status">请至少选择一道题。</p>}
          </>
        )}
    </section>
  );
}
