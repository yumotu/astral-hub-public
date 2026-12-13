import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Menu, PanelRight } from 'lucide-react';
import { AssistantComposer } from './AssistantComposer';
import { AssistantComposerActions } from './AssistantComposerActions';
import { AssistantUserMessage } from './AssistantUserMessage';
import { useMobilePanels } from './MobilePanels';
import { ConversationTargetDialog, UnifiedConversationNavigation, useUnifiedConversations } from './UnifiedConversations';
import { preparationTextLimit } from '../../shared/conversation-preparation.mjs';
import { ComposerNotice, type ComposerNoticeState } from './ComposerNotice';
import type { Settings } from './types';
import { api } from './data';
import './conversation-preparation.css';

export type PreparedMessage = { id: string; text: string };
/** Handoff only from the selected, freshly verified native composer. The journal
 * claims before dispatch, while the native outbox owns delivery/reconciliation. */
export function usePreparedConversation({
  origin,
  nativeId,
  ready,
  draftOnly = false,
  restoreDraft,
  send,
}: {
  origin: 'server' | 'computer' | 'remote';
  nativeId: string;
  ready: boolean;
  draftOnly?: boolean;
  // The notice, when present, belongs to text brought in from outside.
  restoreDraft: (text: string, notice?: ComposerNoticeState) => void;
  send: (message: PreparedMessage, saved: () => void) => unknown;
}) {
  const model = useUnifiedConversations();
  const prep = model?.preparing;
  const latest = useRef({ model, restoreDraft, send });
  latest.current = { model, restoreDraft, send };
  const [verified, setVerified] = useState('');
  const identity = JSON.stringify([prep?.id, origin, nativeId]);
  useEffect(() => {
    setVerified('');
    if (
      origin !== 'remote' ||
      !model ||
      !prep ||
      prep.state !== 'ready' ||
      prep.resumeRequired ||
      prep.native?.origin !== origin ||
      prep.native.nativeId !== nativeId
    )
      return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const path = '/agent/remote/conversations/' + nativeId;
    const verify = async () => {
      try {
        const result = await api<{ conversation?: { id: string } }>(
          model.settings,
          path,
          undefined,
          undefined,
          false,
          { fresh: true, timeout: 8000, signal: controller.signal },
        );
        if (!controller.signal.aborted && result.conversation?.id === nativeId) {
          setVerified(identity);
          return;
        }
      } catch {
        /* Read-only reconciliation; never retry a create or submission. */
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void verify(), 2000);
    };
    void verify();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [model?.settings, identity, prep?.state, prep?.resumeRequired]);
  useEffect(() => {
    if (
      verified !== identity ||
      !ready ||
      !prep ||
      prep.state !== 'ready' ||
      prep.resumeRequired ||
      prep.native?.origin !== origin ||
      prep.native.nativeId !== nativeId
    )
      return;
    const current = latest.current;
    let value;
    try {
      value = current.model!.claimPreparation(prep.id);
    } catch {
      return;
    }
    if (!value) return;
    const saved = () => {
      // A verified room can still lack a valid host setting. Bring both
      // texts into the editor without silently executing either of them.
      const text =
        draftOnly && value.message
          ? [value.message.text, value.draft].filter(Boolean).join('\n\n')
          : value.draft;
      current.restoreDraft(text, value.notice);
      current.model!.finishPreparation(value.id);
    };
    if (value.message && !draftOnly) {
      try {
        void Promise.resolve(current.send(value.message, saved)).catch(() => {});
      } catch {
        /* Durable intent remains recoverable. */
      }
    } else saved();
  }, [
    ready,
    draftOnly,
    origin,
    nativeId,
    prep?.id,
    prep?.state,
    prep?.resumeRequired,
    verified,
    identity,
  ]);
}

export function PreparingConversation({
  settings,
  actions,
  openNavigation,
  manage,
}: {
  settings: Settings;
  actions: ReactNode;
  openNavigation: () => void;
  manage: () => void;
}) {
  const model = useUnifiedConversations()!;
  const prep = model.preparing!;
  const area = useRef<HTMLTextAreaElement>(null),
    history = useRef<HTMLDivElement>(null);
  const { setPanel } = useMobilePanels();
  const [chooseRecovery, setChooseRecovery] = useState(false);
  const legacy = prep.target.origin !== 'remote';
  const [error, setError] = useState(''),
    [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((v) => v + 1), 2400);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setError(''), [prep.id]);
  const waiting = !legacy && (prep.state === 'creating' || (prep.state === 'ready' && !prep.resumeRequired));
  const status =
    legacy ? '旧 Pi 草稿已保留。可另选 DPH 工作区，确认内容后再发送。' :
    prep.state === 'ready'
      ? prep.resumeRequired
        ? '草稿已恢复，确认后继续。'
        : '正在核对会话状态…'
      : prep.state === 'creating'
        ? ['正在连接所选工作区…', '正在准备对话…', '连接完成后即可继续…'][tick % 3]
        : prep.state === 'handed'
          ? '发送交接尚未确认，正文仍保留。'
          : '对话尚未准备完成，内容已保留。';
  const change = (value: string) => {
    try {
      model.preparationDraft(prep.id, value);
      setError('');
    } catch {
      setError('草稿暂时无法保存，请保留当前内容后重试。');
    }
  };
  const submit = () => {
    try {
      model.preparationQueue(prep.id, prep.draft);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <header className="assistant-workspace-heading">
        <button className="mobile-menu icon-btn" aria-label="打开导航" onClick={openNavigation}>
          <Menu size={19} />
        </button>
        <div className="pi-heading-info">
          <h1>新对话</h1>
          <span className="pi-model-status">
            {prep.target.origin === 'remote' ? 'DPH' : 'Pi'} ·{' '}
            {prep.target.locationName || '所选工作区'} · {model.projectName(prep.target)}
          </span>
        </div>
        {actions}
        <button
          className="icon-btn"
          aria-label="打开项目与对话"
          onClick={() => setPanel('conversations')}
        >
          <PanelRight size={18} />
        </button>
      </header>
      <div className="chat-layout pi-layout assistant-layout preparing-workspace">
        <UnifiedConversationNavigation manage={manage} />
        <section className="surface chat-panel">
          <div className="pi-message-area">
            <div
              className="message-scroll pi-messages"
              ref={history}
              role="region"
              aria-label="准备中的对话消息"
              tabIndex={0}
            >
              <div className="pi-message-content">
                {prep.message && (
                  <AssistantUserMessage
                    input={prep.message.text}
                    at={prep.createdAt}
                    settings={settings}
                    conversation={prep.id}
                  />
                )}
                <p className="conversation-preparation-status" role="status">
                  {waiting && <LoaderCircle size={16} className="spin" />}
                  {status}
                </p>
                {prep.message && waiting && (
                  <p className="field-help">首条消息已保留，准备完成后发送。</p>
                )}
                {!legacy && prep.message && prep.state !== 'handed' && (
                  <button
                    className="text-link"
                    onClick={() => {
                      try {
                        model.preparationEdit(prep.id);
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    编辑待发送消息
                  </button>
                )}
                {!legacy && prep.error && (
                  <p className="error" role="alert">
                    {prep.error}
                  </p>
                )}
                {!legacy && !waiting && prep.state !== 'handed' && prep.state !== 'ready' && (
                  <button
                    className="secondary"
                    onClick={() => void model.retryPreparation(prep.id)}
                  >
                    核对并继续连接
                  </button>
                )}
                {!legacy && prep.state === 'ready' && prep.resumeRequired && (
                  <button
                    className="secondary"
                    onClick={() => {
                      try {
                        model.resumePreparation(prep.id);
                      } catch {
                        setError('本地保存失败，请保留内容后重试。');
                      }
                    }}
                  >
                    继续此对话
                  </button>
                )}
                {legacy && (
                  <>
                    {prep.draft && <p className="work-assistant-draft-preview">{prep.draft}</p>}
                    {prep.state !== 'handed' && (prep.message?.text || prep.draft) && (
                      <button type="button" className="secondary" onClick={() => setChooseRecovery(true)}>
                        将文字草稿带入 DPH
                      </button>
                    )}
                  </>
                )}
                {prep.state === 'handed' && (
                  <>
                    <p className="field-help">
                      不会自动重复发送。内容保留在此，可复制后对照已有记录。
                    </p>
                    <button
                      className="secondary"
                      onClick={() => model.openPreparedConversation(prep.id)}
                    >
                      查看对话记录
                    </button>
                  </>
                )}
                <div className="conversation-preparation-discard">
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => {
                      try {
                        model.discardPreparation(prep.id);
                      } catch {
                        setError('本地草稿暂时无法移除，内容仍保留，请稍后重试。');
                      }
                    }}
                  >
                    放弃本地草稿
                  </button>
                  <p className="field-help">
                    只移除此处草稿，不取消已发出的请求；已有对话和主机记录仍保留。
                  </p>
                </div>
              </div>
            </div>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {!legacy && prep.notice && (
            <ComposerNotice
              notice={prep.notice}
              engine="dph"
              clear={() => {
                try {
                  model.preparationBring(prep.id, { text: '', notice: prep.notice! });
                  setError('');
                } catch {
                  setError('草稿暂时无法保存，请保留当前内容后重试。');
                }
              }}
            />
          )}
          {!legacy && <AssistantComposer
            area={area}
            history={history}
            value={prep.draft}
            onValue={change}
            send={submit}
            upload={async () => setError('对话连接完成后可上传附件，文字草稿会保留。')}
            attributes={{
              'aria-label': '新对话消息',
              placeholder: '发送消息… 连接完成后开始处理',
              maxLength: preparationTextLimit(prep.target.origin),
            }}
          >
            <AssistantComposerActions
              scope={prep.id}
              thinkingLevel="off"
              changeThinking={() => {}}
              thinkingDisabled
              thinkingDisabledReason="连接完成后可选择主机支持的思考强度。"
              insertVoice={(text) => change(prep.draft + text)}
              terminal={() => {}}
              terminalDisabled
              terminalDisabledReason="连接完成后可打开终端。"
              attach={() => {}}
              attachmentDisabled
              attachmentDisabledReason="连接完成后可上传附件。"
              commands={() => {}}
              commandsDisabled
              commandsDisabledReason="连接完成后可使用主机命令。"
              working={false}
              hasContent={!!prep.draft.trim()}
              stop={() => {}}
              sendDisabled={!prep.draft.trim() || !!prep.message || prep.state === 'handed'}
              sendDisabledReason={
                prep.message ? '首条消息已保留，可先编辑补充或修改待发送消息。' : '请输入消息。'
              }
              sendLabel="发送"
              sendAria="提交新对话消息"
            />
          </AssistantComposer>}
        </section>
      </div>
      {chooseRecovery && legacy && (
        <ConversationTargetDialog
          title="将旧草稿带入 DPH"
          close={() => setChooseRecovery(false)}
          manage={manage}
          submit={(target) => model.create(target, {
            text: [prep.message?.text, prep.draft].filter(Boolean).join('\n\n'),
            notice: prep.notice,
          })}
        />
      )}
    </>
  );
}
