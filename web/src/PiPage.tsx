import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Mail, Menu, Monitor, PanelRight, Plus } from 'lucide-react';
import { serverIdentity } from './session';
import { useMobilePanels } from './MobilePanels';
import { ConversationDialog } from './ConversationMenu';
import { NativeSegmentHistory } from './ConversationSegmentHistory';
import { DshRemoteWorkspace, RemoteConnectionManager } from './DshRemote';
import { MailAssistant } from './MailAssistant';
import { WorkLegacyRecovery } from './WorkLegacyRecovery';
import { PreparingConversation } from './PreparingConversation';
import {
  ConversationSegmentHistory,
  ConversationTargetDialog,
  findUnifiedConversation,
  UnifiedConversationNavigation,
  UnifiedConversationsProvider,
  useUnifiedConversations,
  type NativeConversationRef,
  type UnifiedConversation,
} from './UnifiedConversations';
import type { ComposerPrefill } from './ComposerNotice';
import type { PiWorkspaceDrafts } from './pi-workspace-drafts';
import type { AuthSession, Settings } from './types';
import { assistantTargetStorageKey, readAssistantTarget } from '../../shared/assistant-target.mjs';
import './message-actions.css';
import './PiPage.css';

export type AssistantOpenRequest = {
  owner: string;
  server: string;
  origin?: NativeConversationRef['origin'];
  nativeId: string;
};

type AssistantProps = {
  workspaceDrafts?: PiWorkspaceDrafts;
  settings: Settings;
  session: AuthSession | null;
  login: () => void;
  shellActions: ReactNode;
  openNavigation: () => void;
  openRequest?: AssistantOpenRequest | null;
  requestShown?: (request: AssistantOpenRequest) => void;
  prefills?: ComposerPrefill[];
  pausedShare?: string;
  pauseShare?: (id: string) => void;
  prefillShown?: (id: string) => void;
  nextShare?: (id: string) => void;
};

export function PiPage(props: AssistantProps) {
  if (!props.session)
    return (
      <>
        <header className="assistant-workspace-heading">
          <button
            className="mobile-menu icon-btn"
            aria-label="打开导航"
            onClick={props.openNavigation}
          >
            <Menu size={19} />
          </button>
          <h1>智能助手</h1>
          <div className="workspace-header-actions">{props.shellActions}</div>
        </header>
        <section className="surface chat-panel assistant-landing work-assistant-empty">
          <h2>登录后使用智能助手</h2>
          <button className="secondary" onClick={props.login}>
            登录账号
          </button>
        </section>
      </>
    );
  return (
    <UnifiedConversationsProvider
      key={JSON.stringify([serverIdentity(props.settings), props.session.user.id])}
      settings={props.settings}
      owner={props.session.user.id}
    >
      <WorkAssistant {...props} session={props.session} />
    </UnifiedConversationsProvider>
  );
}

function WorkAssistant(props: AssistantProps & { session: AuthSession }) {
  const model = useUnifiedConversations()!;
  const owner = props.session.user.id;
  const server = serverIdentity(props.settings);
  const [connections, setConnections] = useState(false);
  const [mail, setMail] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [entryError, setEntryError] = useState('');
  const { setConversationsAvailable, setPanel } = useMobilePanels();
  const shares = props.prefills?.filter((v) => v.owner === owner && v.server === server) ?? [];
  const prefill = shares[0];
  const waitingPrefill = prefill && prefill.id !== props.pausedShare ? prefill : null;
  const legacy =
    model.selected && model.selected.origin !== 'remote'
      ? findUnifiedConversation(model, model.selected.origin, model.selected.nativeId)
      : null;
  const showLegacy = !!model.selected && model.selected.origin !== 'remote';

  useEffect(() => {
    setConversationsAvailable(true);
    return () => setConversationsAvailable(false);
  }, [setConversationsAvailable]);

  useEffect(() => {
    const request = props.openRequest;
    if (!request || request.owner !== owner || request.server !== server) return;
    if (request.origin) {
      model.select({ origin: request.origin, nativeId: request.nativeId });
      setEntryError('');
    } else {
      if (!model.ready) return;
      const matches = model.conversations.filter(
        (conversation) =>
          conversation.id === request.nativeId ||
          conversation.segments.some((segment) => segment.nativeId === request.nativeId),
      );
      if (matches.length === 1) {
        model.select(matches[0].active);
        setEntryError('');
      } else {
        setEntryError(
          matches.length
            ? '此链接对应多段记录，请从项目与对话列表选择。'
            : '当前账号没有可读取的这段记录。',
        );
      }
    }
    props.requestShown?.(request);
  }, [
    props.openRequest,
    owner,
    server,
    model.ready,
    model.conversations,
    model.select,
    props.requestShown,
  ]);

  useEffect(() => {
    const openHistory = (event: Event) => {
      const id = (event as CustomEvent<{ conversationId?: string }>).detail?.conversationId;
      if (id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
        model.select({ origin: 'server', nativeId: id });
    };
    window.addEventListener('astral-open-pi', openHistory);
    return () => window.removeEventListener('astral-open-pi', openHistory);
  }, [model.select]);

  const manage = () => setConnections(true);
  const actions = (
    <div className="workspace-header-actions">
      <details
        className="assistant-options"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.preventDefault();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }
        }}
      >
        <summary aria-label="助手选项">
          <span>DPH</span>
          <ChevronDown size={12} />
        </summary>
        <div className="assistant-options-menu">
          {prefill && !waitingPrefill && (
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.closest('details')!.open = false;
                props.pauseShare?.('');
              }}
            >
              待选工作区 · {shares.length}
            </button>
          )}
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.closest('details')!.open = false;
              setMail(true);
            }}
          >
            <Mail size={16} />
            邮件助手
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.closest('details')!.open = false;
              manage();
            }}
          >
            <Monitor size={16} />
            管理 DPH 连接
          </button>
        </div>
      </details>
      {props.shellActions}
    </div>
  );
  return (
    <>
      {(model.error || entryError) && (
        <p className="error unified-engine-error" role="alert">
          {model.error || entryError}
        </p>
      )}
      {model.preparing && (
        <PreparingConversation
          settings={props.settings}
          actions={actions}
          openNavigation={props.openNavigation}
          manage={manage}
        />
      )}
      {showLegacy ? (
        !model.preparing && (
          <LegacyHistory
            key={model.selected!.nativeId}
            settings={props.settings}
            conversation={legacy}
            ready={model.ready}
            selected={model.selected!}
            actions={actions}
            openNavigation={props.openNavigation}
            manage={manage}
            draft={props.workspaceDrafts?.entries.get(model.selected!.nativeId)}
          />
        )
      ) : (
        <div hidden={!!model.preparing} className="work-assistant-remote assistant-runtime-surface">
          <DshRemoteWorkspace
            settings={props.settings}
            owner={owner}
            actions={actions}
            openNavigation={props.openNavigation}
            manage={manage}
            startNew={() => setNewOpen(true)}
          />
        </div>
      )}
      {(newOpen || waitingPrefill) && (
        <ConversationTargetDialog
          key={waitingPrefill?.id ?? 'blank'}
          title={waitingPrefill ? '选择接收草稿的 DPH 工作区' : '新对话'}
          draft={!!waitingPrefill}
          manage={manage}
          close={() => {
            setNewOpen(false);
            if (waitingPrefill) props.pauseShare?.(waitingPrefill.id);
          }}
          submit={async (target) => {
            await model.create(
              target,
              waitingPrefill
                ? {
                    text: waitingPrefill.text,
                    notice: { source: waitingPrefill.source, truncated: waitingPrefill.truncated },
                  }
                : undefined,
            );
            if (waitingPrefill) props.prefillShown?.(waitingPrefill.id);
            setPanel(null);
          }}
        >
          {waitingPrefill && (
            <IncomingDraft
              draft={waitingPrefill}
              remaining={shares.length - 1}
              next={() => props.nextShare?.(waitingPrefill.id)}
            />
          )}
        </ConversationTargetDialog>
      )}
      {connections && (
        <ConversationDialog title="管理 DPH 连接" close={() => setConnections(false)}>
          <RemoteConnectionManager
            settings={props.settings}
            changed={() => {
              void model.refreshTargets();
              void model.refreshManagement().catch(() => {});
            }}
          />
        </ConversationDialog>
      )}
      {mail && (
        <MailAssistant
          settings={props.settings}
          session={props.session}
          onClose={() => setMail(false)}
        />
      )}
    </>
  );
}

function IncomingDraft({ draft, remaining, next }: {
  draft: ComposerPrefill;
  remaining: number;
  next: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = preview.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [draft.text, expanded]);
  return (
    <section className="work-share" aria-label="待带入的草稿">
      <p ref={preview} tabIndex={expanded ? 0 : undefined} className="work-assistant-draft-preview" data-expanded={expanded}>{draft.text}</p>
      {draft.truncated && <p role="status">仅收到部分内容，请先核对原文。</p>}
      <div>
        {(clipped || expanded) && <button type="button" aria-expanded={expanded} onClick={() => {
          if (preview.current) preview.current.scrollTop = 0;
          setExpanded(!expanded);
        }}>
          {expanded ? '收起原文' : '展开原文'}
        </button>}
        <small role="status">{remaining ? '另有 ' + remaining + ' 条待选' : ''}</small>
        {remaining > 0 && <button type="button" onClick={next}>下一条</button>}
      </div>
    </section>
  );
}

function LegacyHistory({
  settings,
  conversation,
  ready,
  selected,
  actions,
  openNavigation,
  manage,
  draft,
}: {
  settings: Settings;
  conversation: UnifiedConversation | null | undefined;
  ready: boolean;
  selected: Pick<NativeConversationRef, 'origin' | 'nativeId'>;
  actions: ReactNode;
  openNavigation: () => void;
  manage: () => void;
  draft?: PiWorkspaceDrafts['entries'] extends Map<string, infer Draft> ? Draft : never;
}) {
  const model = useUnifiedConversations()!;
  const { displayPanel, setPanel } = useMobilePanels();
  const [switchOpen, setSwitchOpen] = useState(false);
  const paired =
    selected.origin === 'computer'
      ? readAssistantTarget(
          localStorage,
          assistantTargetStorageKey(serverIdentity(settings), model.owner),
        )
      : null;
  const localDraftRef: NativeConversationRef | null =
    selected.origin === 'server' || paired?.conversationId === selected.nativeId
      ? {
          ...selected,
          runtime: {
            backend: 'pi',
            location: selected.origin === 'computer' ? 'computer' : 'server',
            deviceId: paired?.deviceId || null,
            projectId: paired?.projectId || null,
            connectionId: null,
            sessionKey: selected.nativeId,
          },
        }
      : null;
  return (
    <>
      <header className="assistant-workspace-heading">
        <button className="mobile-menu icon-btn" aria-label="打开导航" onClick={openNavigation}>
          <Menu size={19} />
        </button>
        <div className="pi-heading-info">
          <h1>{conversation?.title || '对话记录'}</h1>
          {conversation && <small className="pi-model-status">Pi 历史 · 只读</small>}
        </div>
        {actions}
        <button
          className="mobile-project-navigation icon-btn"
          aria-label="项目与对话"
          aria-controls="unified-project-navigation"
          aria-expanded={displayPanel === 'conversations'}
          onClick={() => setPanel(displayPanel === 'conversations' ? null : 'conversations')}
        >
          <PanelRight size={17} />
        </button>
      </header>
      <div className="chat-layout pi-layout assistant-layout dsh-workspace">
        <UnifiedConversationNavigation manage={manage} />
        <div className="surface chat-panel server-chat-panel">
          {conversation ? (
            <>
              <div className="message-scroll pi-messages">
                <div className="pi-message-content">
                  <ConversationSegmentHistory settings={settings} {...conversation.active} />
                  <NativeSegmentHistory settings={settings} segment={conversation.active} legacy />
                  <WorkLegacyRecovery
                    settings={settings}
                    segment={conversation.active}
                    draft={draft}
                    manage={manage}
                  />
                </div>
              </div>
              <footer className="work-assistant-history-actions">
                {conversation.runState?.busy && (
                  <p role="status">{conversation.runState.label}。请核对旧任务后继续。</p>
                )}
                <button
                  type="button"
                  className="primary"
                  disabled={model.busy || !!conversation.runState?.busy}
                  onClick={() => setSwitchOpen(true)}
                >
                  <Plus size={16} />
                  带到 DPH 新对话
                </button>
              </footer>
            </>
          ) : (
            <section className="work-assistant-empty">
              <p role="status">{ready ? '这段会话没有已保存的记录。' : '正在读取对话记录…'}</p>
              {ready && localDraftRef && (
                <WorkLegacyRecovery
                  settings={settings}
                  segment={localDraftRef}
                  draft={draft}
                  manage={manage}
                />
              )}
            </section>
          )}
        </div>
      </div>
      {switchOpen && conversation && (
        <ConversationTargetDialog
          title="带到 DPH 新对话"
          current={conversation.active}
          manage={manage}
          close={() => setSwitchOpen(false)}
          submit={(target) => model.switchEngine(conversation, target)}
        />
      )}
    </>
  );
}
