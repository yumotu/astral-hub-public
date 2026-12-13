import { Info } from 'lucide-react';
import { appDraftTextLimit } from '../../shared/app-entry.mjs';
import './composer-notice.css';

export type ComposerPrefillSource = 'share' | 'selection' | 'link';
/** Text from outside the app. It fills a new conversation and waits for the account to tap send. */
export type ComposerPrefill = {
  id: string;
  owner: string;
  server: string;
  source: ComposerPrefillSource;
  text: string;
  truncated: boolean;
};
export type ComposerNoticeState = { source: ComposerPrefillSource; truncated: boolean };

const notices: Record<ComposerPrefillSource, string> = {
  share: '已带入分享的文字。发送后会交给服务器上的管家处理。',
  selection: '已带入选中的文字，写下你的问题后发送。发送后会交给服务器上的管家处理。',
  link: '已带入链接里的文字。发送后会交给服务器上的管家处理。',
};

export function ComposerNotice({
  notice,
  clear,
  engine,
}: {
  notice: ComposerNoticeState;
  clear: () => void;
  engine?: 'dph';
}) {
  return (
    <div className="composer-notice" role="status" aria-live="polite">
      <Info size={16} className="composer-notice-icon" aria-hidden="true" />
      <div className="composer-notice-copy">
        <p>{engine === 'dph' ? '文字已带入草稿。确认内容后，发送到所选 DPH 工作区。' : notices[notice.source]}</p>
        {notice.truncated && (
          <p className="composer-notice-more">内容较长，只带入了前 {appDraftTextLimit} 字。</p>
        )}
      </div>
      <button type="button" className="composer-notice-clear" onClick={clear}>
        清空
      </button>
    </div>
  );
}
