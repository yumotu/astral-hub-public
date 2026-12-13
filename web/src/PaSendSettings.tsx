import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { accountScope, loadSession } from './session';
import type { Settings } from './types';
import { sendSettings, saveSendSettings, type SendSettings } from './pa-send-settings';
import { ChoiceField } from './shell/ChoiceField';
import './pa-preferences.css';

export function DeliveryFields({
  value,
  onChange,
  disabled = false,
  busy = false,
}: {
  value: SendSettings;
  onChange: (next: SendSettings) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <>
      <ChoiceField
        label="发送方式"
        value={value.mode}
        disabled={disabled || busy}
        onChoose={(mode) => onChange({ ...value, mode: mode as SendSettings['mode'] })}
        options={[
          { value: 'conversation', label: '持续对话' },
          { value: 'planning', label: '协作执行' },
          { value: 'delegate', label: '独立委派' },
        ]}
      />
      <small>
        {value.mode === 'conversation'
          ? '直接聊天。明确提出安排时间时，在本地生成方案。'
          : value.mode === 'planning'
            ? '根据日程和待办整理方案。加入日程前须由你确认。'
            : '把任务交给选定的执行器，进度会回到星屿。'}
      </small>
      {value.mode === 'conversation' && (
        <ChoiceField
          label="执行偏好"
          value={value.thinking}
          disabled={busy}
          onChoose={(thinking) =>
            onChange({ ...value, thinking: thinking === 'high' ? 'high' : 'off' })
          }
          options={[
            { value: 'off', label: '默认' },
            { value: 'high', label: '深度思考' },
          ]}
        />
      )}
    </>
  );
}
function ScopedPreferences({ scope }: { scope: string }) {
  const [prefs, set] = useState(() => sendSettings(scope));
  const [warning, show] = useState('');
  return (
    <details className="pa-defaults">
      <summary>
        星屿发送偏好
        <ChevronDown size={16} aria-hidden />
      </summary>
      <div className="pa-pref-content">
        <DeliveryFields
          value={prefs}
          onChange={(value) => {
            if (saveSendSettings(scope, value)) {
              set(value);
              show('已保存到本机，下次打开星屿时使用。');
            } else show('未能保存，请检查本机存储空间。');
          }}
        />
        {warning && <small role="status">{warning}</small>}
      </div>
    </details>
  );
}
export function PaSendSettings({ settings }: { settings: Settings }) {
  const session = loadSession(settings);
  if (!session || session.token !== settings.sessionToken) return null;
  const scope = JSON.stringify([accountScope(settings, session), session.user.id]);
  return <ScopedPreferences key={scope} scope={scope} />;
}
