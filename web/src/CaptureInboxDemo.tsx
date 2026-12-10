import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  captureAgendaPath,
  captureProjectPath,
  type CaptureEntry,
} from '../../shared/capture-inbox.mjs';
import { CaptureInbox, type CaptureRequest } from './CaptureInbox';
import { ThemeProvider } from './Theme';
import './theme.css';

const server = 'https://demo.astral.invalid';
const text = '  https://example.invalid/meeting\r\n整理会议记录。  ';
const original = {
  id: 'edb76cf5-4242-4000-8000-e76ca236d667',
  source: 'share',
  text,
  truncated: false,
} as const;
const records = new Map<string, string>();
const requestLog: { owner: string; path: string; body?: Record<string, string | undefined> }[] = [];

function Demo() {
  const [owner, setOwner] = useState('demo-a');
  const [incoming, setIncoming] = useState<CaptureEntry | null>(null);
  const [mode, setMode] = useState('normal');
  const [attempts, setAttempts] = useState(0);
  const request: CaptureRequest = async (path, signal, body) => {
    signal.throwIfAborted();
    requestLog.push({ owner, path, body });
    if (path === captureProjectPath) {
      if (mode === 'fail') throw new Error('模拟连接失败，请重试。');
      return { projects: mode === 'empty' ? [] : [{ id: 'demo-project', name: '演示项目' }] };
    }
    if (!body || ![captureAgendaPath, captureProjectPath + '/captures'].includes(path))
      throw new Error('未知演示请求');
    const id = body.captureId ?? body.id;
    const key = JSON.stringify([owner, path, id]);
    const frozen = JSON.stringify(body);
    const previous = records.get(key);
    if (previous && previous !== frozen) throw new Error('模拟 409：该编号已有其他内容。');
    records.set(key, frozen);
    setAttempts((value) => value + 1);
    if (mode === 'fail' && !previous) throw new Error('模拟回执丢失，服务器已收到，重试同一请求。');
    return { item: { id } };
  };
  (window as Window & { captureDemoRequests?: typeof requestLog }).captureDemoRequests = requestLog;
  return (
    <main style={{ maxWidth: 520, margin: 'auto', padding: '24px 12px' }}>
      <h1>待整理演示</h1>
      <p>使用合成账号、原文和接口回执。点击「待整理」打开收件箱。</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => setIncoming(original)}>模拟系统分享</button>
        <button onClick={() => setIncoming({ ...original, id: crypto.randomUUID() })}>
          再次独立分享
        </button>
        <button
          onClick={() =>
            setIncoming({ ...original, id: crypto.randomUUID(), text: '字'.repeat(4001) })
          }
        >
          分享长文本
        </button>
        <button
          onClick={() => {
            setIncoming(null);
            setOwner(owner === 'demo-a' ? 'demo-b' : 'demo-a');
          }}
        >
          切换演示账号
        </button>
        <label>
          模拟接口
          <select value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="normal">正常</option>
            <option value="empty">无可用项目</option>
            <option value="fail">连接失败与回执丢失</option>
          </select>
        </label>
        <CaptureInbox
          key={owner}
          server={server}
          owner={owner}
          incoming={incoming ? [incoming] : []}
          clearIncoming={(id) => setIncoming((value) => (value?.id === id ? null : value))}
          request={request}
        />
      </div>
      <p>模拟写入请求 {attempts} 次</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <Demo />
  </ThemeProvider>,
);
