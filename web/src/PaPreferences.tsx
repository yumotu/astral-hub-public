import { ChevronDown } from 'lucide-react';
import { DeliveryFields } from './PaSendSettings';
import type { SendChoice } from './pa-send-settings';
import type { Computer, Runtime } from './pa-client';
import { roomAccess, type ChatEntry } from './pa-chat-session';
import { findProjects } from './project-finder';
import { ChoiceField } from './shell/ChoiceField';
import './pa-preferences.css';

type Mode = SendChoice;
type Thinking = 'off' | 'high';
type Props = {
  mode: Mode;
  thinking: Thinking;
  selected: string;
  catalogue: ChatEntry[];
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
    catalogue.map(item => ({ id: item.id, name: item.title || '未命名对话', access: roomAccess(item) })),
    '',
  ).map(({ project: { id: value, name: title, access }, suffix }) => {
    const detail = suffix ? access + ' · 编号 ' + suffix : access;
    return { value, title, label: detail + ' · ' + title, detail };
  });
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
  return (
    <details className="pa-defaults">
      <summary>
        星屿发送偏好
        <ChevronDown size={16} aria-hidden />
      </summary>
      <div className="pa-pref-content" role="group" aria-label="发送偏好">
        <DeliveryFields
          value={{ mode, thinking }}
          busy={busy}
          disabled={attaching}
          onChange={(next) => {
            if (next.mode !== mode) onMode(next.mode);
            if (next.thinking !== thinking) onThinking(next.thinking);
          }}
        />
        {mode === 'conversation' && (
          <ChoiceField
            label="目标话题"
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
        )}
        {mode === 'delegate' && (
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
            周期计划与简报
          </button>
        </div>
      </div>
    </details>
  );
}
