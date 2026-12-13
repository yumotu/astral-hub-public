import { useRef, type Ref, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowUp,
  ChevronDown,
  MessagesSquare,
  Mic,
  Paperclip,
  Square,
  Workflow,
  X,
} from 'lucide-react';
import './pa-composer.css';

type Props = {
  editor: Ref<HTMLTextAreaElement>;
  trigger: Ref<HTMLButtonElement>;
  mode: 'delegate' | 'conversation';
  open: boolean;
  draft: string;
  files: readonly File[];
  readOnly: boolean;
  allowPicker: boolean;
  allowMic: boolean;
  voice: string;
  disabled: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onChange: (text: string) => void;
  onSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemove: (index: number) => void;
  onPreferences: () => void;
  onVoice: () => void;
};

export function PaComposer(props: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const delegate = props.mode === 'delegate';
  const ModeIcon = delegate ? Workflow : MessagesSquare;
  const recording = props.voice !== 'idle';
  const VoiceIcon = recording ? Square : Mic;
  const voiceLabel = recording ? '停止语音输入' : '语音输入';
  return (
    <form className="pa-composer pa-write" onSubmit={props.onSubmit}>
      <input ref={picker} type="file" multiple hidden onChange={props.onSelect} />
      {props.files.length > 0 && (
        <div className="pa-attachments" aria-label="已选附件">
          {props.files.map((file, index) => (
            <button
              key={index}
              type="button"
              disabled={props.readOnly}
              aria-label={'移除 ' + file.name}
              title={file.name}
              onClick={() => props.onRemove(index)}
            >
              <span>{file.name}</span>
              <X size={14} aria-hidden />
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={props.editor}
        rows={1}
        maxLength={8000}
        autoComplete="off"
        aria-label="给 Personal Agent 写消息"
        placeholder="和星屿说点什么…"
        value={props.draft}
        readOnly={props.readOnly}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          event.preventDefault();
          if (!props.disabled) event.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="pa-compose-row">
        <button
          type="button"
          className="pa-theme"
          aria-label="添加附件"
          title="添加附件"
          disabled={!props.allowPicker}
          onClick={() => picker.current?.click()}
        >
          <Paperclip size={18} aria-hidden />
        </button>
        <button
          type="button"
          className="pa-mode"
          ref={props.trigger}
          aria-label="偏好设置"
          title="偏好设置"
          aria-controls={props.open ? 'pa-preferences' : undefined}
          aria-expanded={props.open}
          onClick={props.onPreferences}
          onKeyDown={(event) => {
            if (!props.open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              props.onPreferences();
            }
          }}
        >
          <ModeIcon size={15} aria-hidden />
          {delegate ? '后台委派' : '持续对话'}
          <ChevronDown size={13} aria-hidden />
        </button>
        <button
          type="button"
          className="pa-theme pa-voice"
          aria-label={voiceLabel}
          title={voiceLabel}
          aria-pressed={props.voice === 'listening'}
          disabled={!props.allowMic}
          onClick={props.onVoice}
        >
          <VoiceIcon size={18} aria-hidden />
        </button>
        <button
          type="submit"
          className="pa-send"
          disabled={props.disabled}
          aria-label="发送消息"
          title={delegate ? '发送委派' : '发送到持续对话'}
        >
          <ArrowUp size={19} aria-hidden />
        </button>
      </div>
    </form>
  );
}
