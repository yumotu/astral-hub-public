import { useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { projectBrief, type BriefProject } from './project-brief';

export function ProjectBrief({ project }: { project: BriefProject }) {
  const { text, omitted } = projectBrief(project);
  const preview = useRef<HTMLTextAreaElement>(null);
  const [state, setState] = useState<'ready' | 'copying' | 'copied' | 'failed'>('ready');

  async function copy() {
    if (state === 'copying') return;
    setState('copying');
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
      preview.current?.focus();
      preview.current?.select();
    }
  }

  return (
    <div className="project-brief">
      <p className="project-progress-muted">
        仅使用已读取的进度。{omitted ? '部分内容已省略，请核对后再复制。' : '请核对后再复制。'}
      </p>
      <textarea
        aria-label="项目进展摘要正文"
        readOnly
        spellCheck={false}
        ref={preview}
        value={text}
      />
      <div className="project-brief-actions">
        <button
          type="button"
          className="primary"
          aria-disabled={state === 'copying'}
          onClick={copy}
        >
          <Copy size={16} aria-hidden="true" />
          复制摘要
        </button>
        <span role="status">
          {state === 'copied'
            ? '摘要已复制'
            : state === 'failed'
              ? '复制失败，请手动复制上方文字。'
              : state === 'copying'
                ? '正在复制…'
                : ''}
        </span>
      </div>
    </div>
  );
}
