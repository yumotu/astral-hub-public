import { useLayoutEffect, type RefObject } from 'react';
import type { Computer, Runtime } from './pa-client';
import type { UnifiedConversation } from './UnifiedConversations';
import { findProjects } from './project-finder';
import { ChoiceField } from './shell/ChoiceField';
import './pa-preferences.css';

type Mode = 'conversation' | 'delegate';
type Thinking = 'off' | 'high';
type Props = {
  trigger: RefObject<HTMLButtonElement | null>;
  panel: RefObject<HTMLDivElement | null>;
  mode: Mode;
  thinking: Thinking;
  selected: string;
  catalogue: UnifiedConversation[];
  catalogueState: 'loading' | 'ready' | 'error';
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
  trigger,
  mode,
  thinking,
  selected,
  catalogue,
  catalogueState,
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
  const rooms = findProjects(
    catalogue.map(({ id, title }) => ({ id, name: title || '未命名对话' })),
    '',
  ).map(({ project: { id: value, name: title }, suffix }) => ({
    value,
    title,
    label: suffix ? title + ' · 编号 ' + suffix : title,
    detail: suffix ? '编号 ' + suffix : '',
  }));
  const projects = findProjects(
    computers.map((item) => ({
      id: item.deviceId + ':' + item.projectId,
      name: item.deviceName + ' · ' + item.projectName,
      item,
    })),
    '',
  ).map(({ project: { id: value, name, item }, suffix }) => {
    const number = suffix ? ' · 编号 ' + suffix : '';
    return {
      value,
      title: item.projectName,
      label: (item.online ? '' : '离线 · ') + name + number,
      detail: item.deviceName + number + (item.online ? '' : ' · 已离线'),
      disabled: !item.online,
    };
  });
  const missingExecutor = executor && !runtimes.includes(executor);
  useLayoutEffect(() => {
    const popup = panel.current;
    const parent = popup?.parentElement;
    const button = trigger.current;
    if (!popup || !button || !parent) return;
    const view = window.visualViewport;
    const place = () => {
      const rect = parent.getBoundingClientRect();
      const x = button.getBoundingClientRect().left - rect.left;
      // Cover optional suggestions without moving the transcript or hiding
      // delivery warnings. Leave the header exposed when there is room.
      const form = button.closest('form');
      const edge =
        parent.querySelector('.pa-ideas[aria-label="快捷句"]') && form
          ? form.getBoundingClientRect().top
          : rect.top;
      const header =
        parent.closest('.pa-page')?.querySelector('.pa-header')?.getBoundingClientRect().bottom ??
        0;
      const top = edge - Math.max(view?.offsetTop ?? 0, edge - header > 192 ? header : 0);
      popup.style.bottom = rect.bottom - edge + 8 + 'px';
      popup.style.left = Math.max(10, Math.min(x, rect.width - popup.offsetWidth - 10)) + 'px';
      popup.style.maxHeight = Math.max(80, Math.min(420, top - 18)) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(parent);
    if (button.form) observer.observe(button.form);
    observer.observe(button);
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    popup
      .querySelector<HTMLElement>('select:not(:disabled), button:not(:disabled)')
      ?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
    };
  }, [panel, trigger]);

  return (
    <div
      className="pa-preferences pa-pref-panel"
      ref={panel}
      id="pa-preferences"
      role="group"
      aria-label="发送偏好"
    >
      <ChoiceField
        label="发送方式"
        value={mode}
        disabled={busy || attaching}
        onChoose={(value) => onMode(value as Mode)}
        options={[
          { value: 'conversation', label: '持续对话' },
          { value: 'delegate', label: '独立委派' },
        ]}
      />
      {mode === 'conversation' ? (
        <>
          <ChoiceField
            label="执行偏好"
            value={thinking}
            disabled={busy}
            onChoose={(value) => onThinking(value as Thinking)}
            options={[
              { value: 'off', label: '默认' },
              { value: 'high', label: '深度思考' },
            ]}
          />
          <ChoiceField
            label="持续对话"
            value={selected}
            disabled={busy || attaching || catalogueState !== 'ready'}
            unavailable={
              catalogueState === 'loading'
                ? '正在读取原对话…'
                : catalogueState === 'error'
                  ? '原对话未读到'
                  : '原对话不可用'
            }
            onChoose={onConversation}
            searchable
            options={[{ value: '', label: '新对话' }, ...rooms]}
          />
        </>
      ) : (
        <>
          <ChoiceField
            label="执行器"
            value={executor || ''}
            disabled={busy || attaching || !runtimes.length}
            unavailable={executor ? executor + ' 暂不可用' : '暂无可用执行器'}
            onChoose={(value) => onExecutor(value as Runtime)}
            options={runtimes.map((value) => ({ value, label: value }))}
          />
          {executor === 'Remote' && (
            <ChoiceField
              label="电脑项目"
              value={computer}
              disabled={busy || attaching || missingExecutor || !computers.length}
              unavailable="原电脑项目不可用"
              onChoose={onComputer}
              searchable
              options={[
                { value: '', label: computers.length ? '选择电脑项目' : '暂无电脑项目' },
                ...projects,
              ]}
            />
          )}
        </>
      )}
      {attaching && <small role="status">请先处理输入框中的附件，再切换目标。</small>}
      <div className="pa-pref-links">
        {mode === 'conversation' && onComplete && (
          <button type="button" onClick={onComplete}>
            打开完整对话
          </button>
        )}
        <button type="button" onClick={onLegacy}>
          原管家与计划
        </button>
      </div>
    </div>
  );
}
