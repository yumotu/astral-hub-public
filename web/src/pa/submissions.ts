import type { FormEvent } from 'react';
import {
  computerAccess,
  computerAuthorizationActive,
  parseComputerAuthorization,
  resolveComputerAuthorization,
} from '../../../shared/computer-authorization.mjs';
import { submitComputerDecision } from '../computer-decision';
import { verifyDelegation, type conversationState } from '../pa-agentcore';
import { personalEntry } from '../pa-chat-session';
import { hubIntent } from '../pa-hub';
import { planIntent } from '../pa-plan-intent';
import {
  bindConversation,
  confirmDelegation,
  conversationKey,
  expectAttachments,
  type PaDrafts,
} from '../pa-unsent-drafts';
import type { useMessageOutbox, OutboxRow } from '../message-outbox';
import type { usePaConversationHistory } from '../pa-conversation-history';
import type { usePaReading } from '../pa-reading';
import type { usePaFollow } from '../pa-follow';
import type { Planning } from '../pa-planning';
import type { SendSettings } from '../pa-send-settings';
import type { DelegatedTask } from '../SuperAgentCaretaker';
import type { Settings } from '../types';
import { statusCode, type Scope } from './api';
import type { Catalogue } from './catalogue';
import type { Composer } from './composer';
import { active, type Delegation } from './delegation';
import type { Message, Mode } from './types';

export function submissionActions({
  settings,
  scope,
  available,
  mode,
  drafts,
  state,
  delegation,
  rooms,
  reading,
  follow,
  engine,
  preferences,
  conversation,
  records,
  outbox,
}: {
  settings: Settings;
  scope: Scope;
  available: boolean;
  mode: Mode;
  drafts: PaDrafts;
  state: Composer;
  delegation: Delegation;
  rooms: Catalogue;
  reading: ReturnType<typeof usePaReading>;
  follow: ReturnType<typeof usePaFollow>;
  engine: Planning;
  preferences: SendSettings;
  conversation: ReturnType<typeof conversationState>;
  records: ReturnType<typeof usePaConversationHistory>;
  outbox: ReturnType<typeof useMessageOutbox>['manager'];
}) {
  const { request, live, scopeSignal } = scope;
  const { mode: sendChoice, thinking } = preferences;
  const {
    choice,
    legacy,
    service,
    chats,
    addConversation,
    titleConversation,
    setLookups,
    currentNative,
    selected,
    canSendToConversation,
  } = rooms;
  const { sendingRows, remainingTasks, turns } = conversation;
  const {
    files,
    busy,
    setError,
    draft,
    draftKey,
    saved,
    pending,
    approval,
    preparedFiles,
    submitting,
    voice,
    unknownDraft,
    executor,
    canAttach,
    target,
    clearDraft,
    resetComposer,
    setEditor,
    editor,
    work,
    missing,
    retryOnly,
    delivery,
    setDraft,
    setFiles,
    latestDraft,
    composer,
  } = state;
  const isAuthorization = !!parseComputerAuthorization(draft.trim());
  const readOnly = mode === 'conversation' && legacy;
  const needsModel =
    mode === 'conversation' &&
    !readOnly &&
    sendChoice !== 'planning' &&
    !isAuthorization &&
    (!!files.length ||
      (!hubIntent(draft) && !planIntent(draft, engine.run?.status === 'ready', false)));
  const serviceBlocked = service !== 'ready' && needsModel;
  // A deterministic plan works without a model. Keep its confirmation and
  // recovery actions visible until a draft actually requires a completion.
  const explainModel = needsModel && (!engine.current || !!draft.trim() || !!files.length);
  const sendDisabled =
    readOnly ||
    serviceBlocked ||
    !available ||
    engine.busy ||
    records.firstUnavailable ||
    (sendChoice === 'planning' && !!files.length) ||
    missing > 0 ||
    !!busy ||
    voice.status !== 'idle' ||
    (!draft.trim() && !files.length) ||
    (!!retryOnly && !files.length) ||
    (isAuthorization && !!files.length) ||
    (!!files.length && !canAttach) ||
    (!isAuthorization &&
      (mode === 'delegate'
        ? !!unknownDraft || !executor || (executor === 'Remote' && !target?.online)
        : !!selected && !canSendToConversation));

  async function ensureConversation() {
    const id = (drafts.pendingConversation ??= crypto.randomUUID());
    const room = await chats.create(id, scopeSignal.current?.signal);
    const conversation = personalEntry(room);
    if (!live()) return conversation;
    // Keep the durable request UUID separate from the namespaced draft key.
    if (!bindConversation(drafts, id, saved, conversation.id))
      throw new Error('目标对话已有草稿，请在会话列表核对。');
    addConversation(conversation);
    return conversation;
  }

  async function prepareConversationFiles(
    conversationId: string,
    attempt: { id: string; files: File[] },
  ) {
    if (!attempt.files.length) return [];
    const { uploadChatFile } = await import('../chat-file-transport');
    if (preparedFiles.current?.id !== attempt.id)
      preparedFiles.current = { id: attempt.id, files: [] };
    const staged = preparedFiles.current.files;
    for (const file of attempt.files.slice(staged.length)) {
      if (!live()) return staged;
      staged.push(
        await uploadChatFile(settings, conversationId, file, {
          source: 'pa',
          signal: scopeSignal.current?.signal,
        }),
      );
    }
    return staged;
  }

  async function upload(id: string, chosen: File[], staged: string[], signal?: AbortSignal) {
    if (!chosen.length) return;
    const { uploadChatFile } = await import('../chat-file-transport');
    for (const file of chosen.slice(staged.length)) {
      if (!live()) return;
      const uploaded = await uploadChatFile(settings, id, file, { signal });
      if (!live()) return;
      staged.push(uploaded.id);
    }
  }

  function accept(entry: Message, task: DelegatedTask) {
    delegation.receive(task);
    delegation.append([
      { ...entry, state: undefined, taskId: task.id },
      {
        id: entry.id + '-receipt',
        taskId: task.id,
        role: 'assistant',
        state: 'delegated',
        text: task.authorizationRequest ? '电脑操作正在等待你的授权。' : '已收到任务回执。',
        createdAt: entry.createdAt,
      },
    ]);
  }

  async function authorize(target: DelegatedTask, text: string) {
    const revision = target.revision;
    if (
      !revision ||
      (text === '撤销授权'
        ? !computerAuthorizationActive(target, Date.now()) || target.authorization?.backgroundPlanId
        : !target.authorizationRequest || target.authorizationRequest.backgroundPlanId)
    )
      return;
    await work('授权', async () => {
      const previous = approval.current;
      const payload =
        previous?.taskId === target.id && previous.revision === revision && previous.text === text
          ? previous
          : { id: crypto.randomUUID(), taskId: target.id, revision, text };
      approval.current = payload;
      try {
        const result = await submitComputerDecision(
          target,
          payload,
          (decision) => request('/superagent/computer/authorize', decision),
          () => request('/superagent/tasks', undefined, 'GET'),
        );
        accept(
          {
            id: payload.id,
            role: 'user',
            text: '已确认权限变更。',
            createdAt: new Date().toISOString(),
          },
          verifyDelegation(target.id, result?.task),
        );
        approval.current = null;
        if (draft.trim() === text) setEditor(undefined);
      } catch (error) {
        if (statusCode(error) === 409) {
          approval.current = null;
          delegation.refresh();
          throw new Error('授权已变化，刷新后请核对任务状态。');
        }
        throw error;
      }
    });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || sendDisabled) return;
    const input = draft.trim() || '请处理附件';
    if (!files.length && parseComputerAuthorization(input)) {
      const decision = resolveComputerAuthorization(input, delegation.tasks, Date.now());
      if (decision?.candidates.length !== 1) {
        setError('请在对应任务上确认授权或撤销。');
        return;
      }
      void authorize(decision.candidates[0], input);
      return;
    }
    reading.forget();
    follow.toEnd(false);
    if (mode === 'conversation') {
      const intent = files.length
        ? undefined
        : planIntent(input, engine.run?.status === 'ready', sendChoice === 'planning');
      if (intent) {
        void work('规划', async () => {
          const created = await engine.begin(
            input,
            intent.kind === 'adjust' ? intent.budget : undefined,
            false,
            intent.kind === 'adjust',
          );
          if (created && live()) clearDraft();
        });
        return;
      }
      const kind = files.length ? undefined : hubIntent(input);
      if (kind) {
        const after =
          sendingRows.at(-1)?.payload.id ??
          remainingTasks.at(-1)?.id ??
          turns.at(-1)?.turn.id ??
          '';
        const entry = { id: crypto.randomUUID(), after, input, kind };
        setLookups((items) => [...items.slice(-19), entry]);
        clearDraft();
        setError('');
        return;
      }
      void work('发送', async () => {
        const conversation = choice ?? (await ensureConversation());
        if (!live()) return;
        const nativeId = conversation.active.nativeId;
        const old = pending.current;
        const attempt =
          old?.target === nativeId && old.files === files && old.text === input
            ? old
            : { id: crypto.randomUUID(), files, attachments: [], text: input, target: nativeId };
        pending.current = attempt;
        const attached = await prepareConversationFiles(nativeId, attempt);
        if (!live()) return;
        outbox.add(
          {
            id: attempt.id,
            conversationId: nativeId,
            input,
            projectId: conversation.active.runtime.projectId,
            access: 'read',
            thinkingLevel: thinking,
            attachments: attached.map((file) => file.id),
            parentId: null,
            mode: 'queue',
            deliveryPreference: 'queue',
          },
          attached,
        );
        titleConversation(conversation, input);
        if (saved) saved.submission = attempt.id;
        resetComposer(conversationKey(conversation.id));
      });
      return;
    }
    if (
      unknownDraft ||
      !executor ||
      (files.length && !canAttach) ||
      (executor === 'Remote' && !target?.online)
    )
      return;
    void work('发送', async () => {
      const targetKey = target ? target.deviceId + ':' + target.projectId : '';
      const attemptKey = executor + ':' + targetKey;
      const old = pending.current;
      const attempt =
        old?.text === input && old.files === files && old.target === attemptKey
          ? old
          : { id: crypto.randomUUID(), files, attachments: [], text: input, target: attemptKey };
      pending.current = attempt;
      await upload(attempt.id, files, attempt.attachments, scopeSignal.current?.signal);
      if (!live()) return;
      const entry: Message = {
        id: attempt.id,
        role: 'user',
        text: input,
        createdAt: new Date().toISOString(),
        ...(files.length ? { attachments: files.map((file) => file.name) } : {}),
      };
      const remote = executor === 'Remote' && target;
      // Save the original ID before sending so a reload can reconcile without replaying.
      if (saved) saved.delegation = entry.id;
      delegation.append([{ ...entry, state: 'unknown' }]);
      try {
        const result = await request<{ task: DelegatedTask }>(
          remote ? '/superagent/computer/tasks' : '/superagent/tasks',
          {
            id: attempt.id,
            title: input.slice(0, 120),
            input,
            ...(remote
              ? {
                  deviceId: remote.deviceId,
                  projectId: remote.projectId,
                  ...computerAccess(input, 'auto'),
                }
              : {
                  runtime: executor,
                  ...(attempt.attachments.length ? { attachments: attempt.attachments } : {}),
                }),
          },
        );
        accept(entry, verifyDelegation(entry.id, result?.task));
        clearDraft();
      } catch (error) {
        if (statusCode(error) === 0 || statusCode(error) >= 500 || statusCode(error) === 409) {
          throw new Error('提交结果待核对。请查询原回执，避免重复委派。');
        }
        delegation.append([{ ...entry, state: undefined }]);
        throw error;
      }
    });
  }

  function checkReceipt(entry: Message) {
    void work('核对回执', async () => {
      const result = await request<{ task: DelegatedTask | null }>(
        '/superagent/tasks/' + encodeURIComponent(entry.id),
      );
      if (result?.task !== null) {
        accept(entry, verifyDelegation(entry.id, result?.task));
        const confirmed = confirmDelegation(drafts, entry.id);
        const sameText = confirmed && confirmed === saved;
        const sameFiles = pending.current?.id === entry.id && pending.current.files === files;
        if ((sameText || !draft) && sameFiles) resetComposer();
        else if (sameText) setEditor((current) => (current === editor ? undefined : current));
      } else {
        // Only an explicit send after a negative lookup can reuse the prepared request ID.
        delegation.append([{ ...entry, state: undefined }]);
        setError('服务器尚无此回执。可核对内容后自行发送。');
      }
    });
  }

  function stopTask(item: DelegatedTask) {
    if (!active(item) || !item.revision) return;
    void work('停止', async () => {
      try {
        const result = await request<{ task: DelegatedTask }>(
          '/superagent/tasks/' + encodeURIComponent(item.id),
          { revision: item.revision },
          'DELETE',
        );
        delegation.receive(verifyDelegation(item.id, result?.task));
      } catch (error) {
        delegation.refresh();
        throw new Error(
          statusCode(error) === 409
            ? '任务状态已更新，请核对最新版本。'
            : '停止结果待核对，请查看最新任务状态。',
        );
      }
    });
  }

  function takeDraft(row: OutboxRow) {
    if (!currentNative || submitting.current) return;
    // Freeze before awaiting any file read. If the preceding
    // message is confirmed in the meantime, this one stays held.
    void work('取回', async () => {
      const held = outbox.holdForDraft(row, currentNative);
      const ownRejection = held.status === 'rejected' && delivery === held;
      if (missing || (retryOnly && !ownRejection) || files.length + held.files.length > 5)
        throw new Error('消息已暂停。请先处理当前草稿和附件，再取回。');
      const restored: File[] = [];
      if (held.files.length) {
        const { fetchChatFile } = await import('../chat-file-transport');
        for (const meta of held.files) {
          if (meta.source !== 'pa') throw new Error('附件来自其他会话，已暂停取回。');
          const blob = await fetchChatFile(
            settings,
            currentNative,
            meta,
            scopeSignal.current?.signal,
          );
          restored.push(new File([blob], meta.name, { type: blob.type }));
        }
      }
      if (!live() || latestDraft.current.key !== draftKey || latestDraft.current.text !== draft)
        return;
      // A rejected send can already be visible as the unedited
      // original draft. Do not append the same body to itself.
      const recovered = outbox.takeDraft(held, currentNative, ownRejection ? '' : draft, []);
      setDraft(recovered.input);
      const next = [...restored, ...files];
      setFiles(next);
      expectAttachments(drafts, draftKey, next.length);
      pending.current = null;
      preparedFiles.current = null;
      requestAnimationFrame(() => composer.current?.focus());
    });
  }

  return {
    isAuthorization,
    readOnly,
    explainModel,
    sendDisabled,
    send,
    checkReceipt,
    stopTask,
    authorize,
    takeDraft,
  };
}
