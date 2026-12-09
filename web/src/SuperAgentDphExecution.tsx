import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Copy, ExternalLink, ShieldCheck, Square, X } from 'lucide-react';
import {
  executionStatusLabel,
  executionToolLabel,
  executionUsageLabel,
  taskReportBody,
} from '../../shared/superagent-presentation.mjs';
import { api } from './data';
import { useBackLayer } from './back-navigation';
import type { Settings } from './types';
import './superagent-dph.css';
export type DphExecutionTool = {
  id: string;
  name: string;
  status: string;
  output?: string;
};
export type DphExecutionData = {
  task: {
    id: string;
    title: string;
    status: string;
    revision: number;
    report?: string;
    attention?: string;
  };
  execution: {
    sessionId: string;
    messages?: { id: string; role: string; text: string }[];
    tools?: DphExecutionTool[];
    usage?: Record<string, number>;
    readonly: boolean;
  };
};
export function fetchDphExecution(
  settings: Settings,
  taskId: string,
  signal?: AbortSignal,
): Promise<DphExecutionData> {
  return api<DphExecutionData>(
    settings,
    '/superagent/dph/tasks/' + taskId,
    undefined,
    'GET',
    false,
    { fresh: true, signal },
  );
}
export function stopSuperAgentTask(
  settings: Settings,
  taskId: string,
  revision: number,
): Promise<{ task?: Partial<DphExecutionData['task']> & Record<string, unknown> }> {
  return api<{ task?: Partial<DphExecutionData['task']> & Record<string, unknown> }>(
    settings,
    '/superagent/tasks/' + taskId,
    { revision },
    'DELETE',
  );
}
const terminalStatuses = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);
export function SuperAgentDphExecution({
  settings,
  taskId,
  onClose,
  demo,
}: {
  settings: Settings;
  taskId: string;
  onClose: () => void;
  demo?: DphExecutionData;
}) {
  const [data, setData] = useState<DphExecutionData | null>(demo ?? null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyNotice, setCopyNotice] = useState('');
  useEffect(() => {
    if (!copyNotice) return;
    const timer = setTimeout(() => setCopyNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [copyNotice]);
  async function copyId(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice(label + '已复制');
    } catch {
      setCopyNotice('请选中编号进行复制。');
    }
  }
  useBackLayer(true, onClose, 100);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    if (demo) {
      setData(demo);
      return;
    }
    let disposed = false;
    let reading = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const result = await fetchDphExecution(settings, taskId);
        if (!disposed) {
          setData(result);
          setError('');
          if (terminalStatuses.has(result.task.status) && timer) {
            clearInterval(timer);
            timer = undefined;
          }
        }
      } catch (e) {
        if (!disposed) setError(e instanceof Error ? e.message : 'DPH记录不可用。');
      } finally {
        reading = false;
      }
    };
    void read();
    timer = setInterval(() => void read(), 2500);
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
    };
  }, [settings, taskId, demo]);
  async function stop() {
    if (!data || busy) return;
    setBusy(true);
    try {
      if (demo)
        setData({
          ...data,
          task: { ...data.task, status: 'cancelled', report: '本期已停止。' },
        });
      else {
        await stopSuperAgentTask(settings, taskId, data.task.revision);
        setData(await fetchDphExecution(settings, taskId));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '停止结果待核对。');
    } finally {
      setBusy(false);
    }
  }
  const usageLabel = executionUsageLabel(data?.execution.usage);
  const bodyText = (text: string, stripStatus = true) =>
    taskReportBody(text, { demo: !!demo, stripStatus });
  return createPortal(
    <div
      className="sa-dph-backdrop"
      data-no-panel-swipe
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="sa-dph-execution"
        role="dialog"
        aria-modal="true"
        aria-label="DPH 执行对话"
      >
        <header>
          <Bot size={20} />
          <div>
            <strong>{data?.task.title ?? '执行记录'}</strong>
            <small>助手工作记录</small>
          </div>
          <span className="sa-dph-state" data-status={data?.task.status}>
            {data ? executionStatusLabel(data.task.status) : '正在读取'}
          </span>
          <button type="button" aria-label="关闭DPH执行对话" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="sa-dph-transcript" data-conversation-swipe>
          <p className="sa-dph-boundary">
            <ShieldCheck size={14} />
            仅查阅工作区资料与公开信息
          </p>
          {error && <p role="alert">{error}</p>}
          {data?.execution.messages?.map((m) => (
            <article key={m.id} className={'sa-dph-message ' + m.role}>
              <div className="sa-dph-message-head">
                <small>{m.role === 'user' ? '你的任务' : '助手回报'}</small>
                {m.role === 'assistant' && (
                  <button
                    type="button"
                    className="sa-dph-copy-conclusion"
                    onClick={() => void copyId(bodyText(m.text, true), '执行结论')}
                  >
                    复制结论
                  </button>
                )}
              </div>
              <p>{bodyText(m.text, m.role === 'assistant')}</p>
            </article>
          ))}
          {!data?.execution.messages?.some((m) => m.role === 'assistant') && data?.task.report && (
            <article className="sa-dph-message assistant">
              <div className="sa-dph-message-head">
                <small>助手回报</small>
                <button
                  type="button"
                  className="sa-dph-copy-conclusion"
                  onClick={() => void copyId(bodyText(data.task.report!), '执行结论')}
                >
                  复制结论
                </button>
              </div>
              <p>{bodyText(data.task.report)}</p>
            </article>
          )}
          {copyNotice && (
            <p className="sa-dph-copy-notice" role="status">
              {copyNotice}
            </p>
          )}
          {data?.task.attention && <p role="status">{bodyText(data.task.attention)}</p>}
          {!!data?.execution.tools?.length && (
            <ul className="sa-dph-operations" aria-label="处理过程">
              {data.execution.tools.map((tool) => (
                <li key={tool.id}>
                  <span>{executionToolLabel(tool.name)}</span>
                  <span className="sa-dph-tool-state">{executionStatusLabel(tool.status)}</span>
                </li>
              ))}
            </ul>
          )}
          {usageLabel && (
            <p className="sa-dph-usage" aria-label="本次用量">
              {usageLabel}
            </p>
          )}
          {data && (
            <details className="sa-dph-technical">
              <summary>技术溯源</summary>
              <dl>
                <dt>执行编号</dt>
                <dd>
                  <code>{taskId}</code>
                  <button
                    type="button"
                    aria-label="复制执行编号"
                    onClick={() => void copyId(taskId, '执行编号')}
                  >
                    <Copy size={13} />
                  </button>
                </dd>
                <dt>原始会话编号</dt>
                <dd>
                  <code>{data.execution.sessionId}</code>
                  <button
                    type="button"
                    aria-label="复制原始会话编号"
                    onClick={() => void copyId(data.execution.sessionId, '会话编号')}
                  >
                    <Copy size={13} />
                  </button>
                </dd>
              </dl>
              {!!data.execution.tools?.length && (
                <details className="sa-dph-receipts">
                  <summary>查看原始工具回执</summary>
                  {data.execution.tools.map((tool) => (
                    <div key={tool.id}>
                      <small>{executionToolLabel(tool.name)}</small>
                      <pre>{tool.output || '未提供回执正文'}</pre>
                    </div>
                  ))}
                </details>
              )}
            </details>
          )}
        </div>
        <footer>
          {data && ['queued', 'running', 'waiting_user'].includes(data.task.status) && (
            <button type="button" className="secondary" disabled={busy} onClick={() => void stop()}>
              <Square size={14} />
              停止本期
            </button>
          )}
          {!demo && data && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                void api(settings, '/superagent/dph/tasks/' + taskId + '/open', {}).catch((e) =>
                  setError(e.message),
                )
              }
            >
              <ExternalLink size={14} />在 DPH 中打开
            </button>
          )}
          <button type="button" className="secondary" onClick={onClose}>
            返回管家
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
