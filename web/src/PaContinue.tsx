import { useState } from 'react';
import type { PiTurn } from './types';
import { CopyButton } from './CopyButton';


type Props = {
  turns: readonly PiTurn[];
  draft: string;
  missing: number;
  reserved: boolean;
  start: (text: string) => void;
};
export default function PaContinue({ turns, draft, missing, reserved, start }: Props) {
  const [selecting, choose] = useState(false);
  const [picked, setPicked] = useState(new Set<string>());
  const parts = turns.flatMap((turn) =>
    (
      [
        ['我', turn.input],
        ['星屿', turn.output],
      ] as const
    )
      .filter(([, text]) => !!text?.trim())
      .map(([who, text]) => ({ key: turn.id + who, who, text })),
  );
  const selected = parts.filter((item) => picked.has(item.key));
  const text = selected
    .map((item) => item.who + '：' + item.text.replaceAll('\n', '\n> '))
    .join('\n\n> ');
  const quote = text ? '旧对话摘录\n> ' + text + '\n\n' : '';
  return (
    <div className="pa-continue">
      {selecting ? (
        <>
          <p>只带入勾选的文字。可以在输入框里修改，确认后再发送。</p>
          <div className="pa-quote-list">
            {parts.map((part) => (
              <label key={part.key}>
                <input
                  type="checkbox"
                  checked={picked.has(part.key)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(part.key);
                    else next.delete(part.key);
                    setPicked(next);
                  }}
                />
                <span>
                  <small>{part.who}</small>
                  {part.text}
                </span>
              </label>
            ))}
          </div>
          {quote.length > 8000 && <p role="alert">已选原文超过 8000 字，请减少选段。</p>}
          <div className="pa-quote-actions">
            <button onClick={() => choose(false)}>返回</button>
            <button
              className="pa-continue-main"
              disabled={!quote || quote.length > 8000}
              onClick={() => start(quote)}
            >
              {quote ? '带入 ' + selected.length + ' 段原文' : '请先选择原文'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>旧记录和草稿留在这里。附件不会带过去。</p>
          {draft && (
            <div className="pa-old-draft">
              <small>旧草稿</small>
              <p>{draft}</p>
              <CopyButton label="复制旧草稿" text={draft} />
            </div>
          )}
          {!!missing && <p>原草稿有 {missing} 个附件，需要重新选择。</p>}
          <button className="pa-continue-main" onClick={() => start('')}>
            {reserved ? '回到新对话草稿' : '打开空白对话'}
          </button>
          {reserved ? (
            <small>新对话已有草稿，处理后可以带入原文。</small>
          ) : (
            !!parts.length && <button onClick={() => choose(true)}>选择要引用的原文</button>
          )}
        </>
      )}
    </div>
  );
}
