import { useLayoutEffect, type RefObject } from 'react';
import type { Computer, Runtime } from './pa-client';
import type { UnifiedConversation } from './UnifiedConversations';

type Mode = 'conversation' | 'delegate';
type Thinking = 'off' | 'high';
type Props = {
  panel: RefObject<HTMLDivElement | null>;
  mode: Mode;
  thinking: Thinking;
  selected: string;
  catalogue: UnifiedConversation[];
  catalogueReady: boolean;
  executor?: Runtime;
  runtimes: Runtime[];
  computer: string;
  computers: Computer[];
  busy: boolean;
  attaching: boolean;
  onMode: (value: Mode) => void;
  onThinking: (value: Thinking) => void;
  onConversation: (value: string) => void;
  onExecutor: (value: Runtime) => void;
  onComputer: (value: string) => void;
  onComplete?: () => void;
  onLegacy: () => void;
};

export default function PaPreferences({
  panel,
  mode,
  thinking,
  selected,
  catalogue,
  catalogueReady,
  executor,
  runtimes,
  computer,
  computers,
  busy,
  attaching,
  onMode,
  onThinking,
  onConversation,
  onExecutor,
  onComputer,
  onComplete,
  onLegacy,
}: Props) {
  useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>('select:not(:disabled), button:not(:disabled)')
      ?.focus();
  }, [panel]);

  return (
    <div
      className="pa-preferences"
      ref={panel}
      id="pa-preferences"
      role="group"
      aria-label="发送偏好"
    >
      <label>
        发送方式
        <select
          value={mode}
          disabled={busy || attaching}
          onChange={(event) => onMode(event.target.value as Mode)}
        >
          <option value="conversation">持续对话</option>
          <option value="delegate">独立委派</option>
        </select>
      </label>
      {mode === 'conversation' ? (
        <>
          <label>
            执行偏好
            <select
              value={thinking}
              disabled={busy}
              onChange={(event) => onThinking(event.target.value as Thinking)}
            >
              <option value="off">默认</option>
              <option value="high">深度思考</option>
            </select>
          </label>
          <label>
            持续对话
            <select
              value={selected}
              disabled={busy || attaching || !catalogueReady}
              onChange={(event) => onConversation(event.target.value)}
            >
              <option value="">新对话</option>
              {catalogue.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
          {onComplete && (
            <button type="button" onClick={onComplete}>
              打开完整对话
            </button>
          )}
        </>
      ) : (
        <>
          <label>
            执行器
            <select
              value={executor || ''}
              disabled={busy || attaching || !runtimes.length}
              onChange={(event) => onExecutor(event.target.value as Runtime)}
            >
              {runtimes.length ? (
                runtimes.map((runtime) => <option key={runtime}>{runtime}</option>)
              ) : (
                <option value="">暂无可用执行器</option>
              )}
            </select>
          </label>
          {executor === 'Remote' && (
            <label>
              电脑项目
              <select
                value={computer}
                disabled={busy || attaching}
                onChange={(event) => onComputer(event.target.value)}
              >
                <option value="">选择电脑项目</option>
                {computers.map((item) => {
                  const id = item.deviceId + ':' + item.projectId;
                  return (
                    <option key={id} value={id} disabled={!item.online}>
                      {item.deviceName} · {item.projectName}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
        </>
      )}
      <button type="button" onClick={onLegacy}>
        原管家与计划
      </button>
    </div>
  );
}
