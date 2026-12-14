import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ChangeEvent } from 'react';
import {
  attachmentMaxBytes,
  attachmentSizeMessage,
} from '../../../deploy/pi/attachment-limits.mjs';
import { useVoice } from '../PersonalAgentPage';
import {
  clearSnapshot,
  conversationKey,
  delegateKey,
  editDraft,
  expectAttachments,
  moveDraft,
  settleSubmissions,
  type PaDrafts,
} from '../pa-unsent-drafts';
import type { OutboxRow } from '../message-outbox';
import { messageOf } from './api';
import type { Delegation } from './delegation';
import type { Approval, Mode, Runtime, View } from './types';

export function useComposer({
  drafts,
  available,
  live,
  mode,
  view,
  delegation,
  selected,
  canSendToConversation,
  observed,
  rows,
  outboxRows,
}: {
  drafts: PaDrafts;
  available: boolean;
  live: () => boolean;
  mode: Mode;
  view: View;
  delegation: Delegation;
  selected: string;
  canSendToConversation: boolean;
  observed: string[];
  rows: OutboxRow[];
  outboxRows: OutboxRow[];
}) {
  const [editor, setEditor] = useState<{ key: string; text: string }>();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [runtime, setRuntime] = useState<Runtime | ''>(() => drafts.resume?.runtime || '');
  const [computer, setComputer] = useState(() => drafts.resume?.computer || '');
  const submitting = useRef(false);
  const preparedFiles = useRef<{ id: string; files: import('../ChatFiles').ChatFile[] } | null>(
    null,
  );
  const pending = useRef<{
    id: string;
    files: File[];
    attachments: string[];
    text: string;
    target: string;
  } | null>(null);
  const approval = useRef<Approval | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const snapshot = delegation.snapshot;
  const runtimes = (snapshot?.runtimes ?? []).filter(
    (value) =>
      value !== 'Pi' &&
      (value !== 'DPH' || snapshot?.runtimeAvailability?.DPH?.available !== false),
  );
  // Only the first unassigned draft may inherit a default. A later poll must
  // never redirect a chosen destination (or its files) to another executor.
  const preferred = runtime || runtimes[0];
  const executor = runtimes.includes(preferred) ? preferred : undefined;
  const target = snapshot?.computers?.find(
    (item) => item.deviceId + ':' + item.projectId === computer,
  );
  const targetWarning =
    mode === 'delegate' &&
    snapshot &&
    (!executor
      ? preferred
        ? preferred + ' 暂不可用'
        : '暂无可用执行器'
      : executor === 'Remote' && computer && !target?.online
        ? target
          ? '原电脑已离线'
          : '原电脑项目不可用'
        : '');
  const draftKey =
    mode === 'conversation'
      ? conversationKey(selected)
      : delegateKey(executor || runtime, computer);
  const saved = drafts.entries.get(draftKey);
  const [, refreshDraftStatus] = useReducer((value: number) => value + 1, 0);
  const expected = drafts.attachmentCounts?.get(draftKey) ?? 0;
  const missing = Math.max(0, expected - files.length);
  // The workspace outbox is available before the conversation catalogue.
  // Restore a rejected draft immediately, but never restore a confirmed turn.
  const delivery =
    saved?.submission &&
    !observed.includes(saved.submission) &&
    rows.find((row) => row.payload.id === saved.submission);
  const retryOnly = delivery && (delivery.status === 'rejected' || delivery.status === 'unknown');
  const restored = saved?.submission && !retryOnly ? '' : (saved?.text ?? '');
  const draft = editor?.key === draftKey ? editor.text : restored;
  const latestDraft = useRef({ key: draftKey, text: draft });

  function setDraft(text: string) {
    editDraft(drafts, draftKey, text);
    setEditor({ key: draftKey, text });
    latestDraft.current = { key: draftKey, text };
  }

  useLayoutEffect(() => {
    // The first task listing can arrive after typing in an unassigned delegation.
    if (!runtime && executor) {
      moveDraft(drafts, drafts.entries.get(delegateKey('', '')), delegateKey(executor, computer));
      setRuntime(executor);
    }
  }, [runtime, executor, computer, drafts]);

  useLayoutEffect(() => {
    latestDraft.current = { key: draftKey, text: draft };
    if (editor && editor.key !== draftKey) setEditor(undefined);
    drafts.resume =
      mode === 'delegate' && (saved || expected)
        ? { runtime: executor || runtime, computer }
        : undefined;
  }, [draftKey, draft, editor, mode, saved, expected, executor, runtime, computer, drafts]);

  useEffect(() => settleSubmissions(drafts, outboxRows), [drafts, outboxRows]);

  // Recognition can finish after a later keystroke. Append only to its original editor.
  const voice = useVoice(available && view === 'home', (text) => {
    const current = latestDraft.current;
    if (current.key !== draftKey) return;
    setDraft(
      [current.text, text]
        .filter(Boolean)
        .join(current.text.endsWith('\n') ? '' : ' ')
        .slice(0, 8000),
    );
  });
  const canAttach =
    mode === 'conversation'
      ? !selected || canSendToConversation
      : !!executor && !!snapshot?.attachmentRuntimes?.includes(executor);
  const unknownDraft = delegation.messages.some(
    (item) =>
      item.state === 'unknown' &&
      item.role === 'user' &&
      item.text === (draft.trim() || '请处理附件'),
  );

  // Use the same read and cancellation scope for both explicit send paths.
  async function work(label: string, run: () => Promise<void>) {
    if (!available || !live() || submitting.current) return;
    submitting.current = true;
    setBusy(label);
    setError('');
    try {
      await run();
    } catch (error) {
      if (live()) setError(messageOf(error));
    } finally {
      submitting.current = false;
      if (live()) setBusy('');
    }
  }

  function clearDraft() {
    clearSnapshot(drafts, saved);
    resetComposer();
  }

  function resetComposer(key = draftKey) {
    expectAttachments(drafts, key, 0);
    setEditor((current) => (current === editor ? undefined : current));
    setFiles([]);
    pending.current = null;
    preparedFiles.current = null;
  }

  function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    const accepted = chosen.filter((file) => file.size <= attachmentMaxBytes);
    if (!chosen.length) return;
    setError(
      chosen.length !== accepted.length
        ? attachmentSizeMessage
        : files.length + accepted.length > 5
          ? '一次最多发送 5 个附件。'
          : '',
    );
    if (accepted.length && files.length < 5) {
      const next = [...files, ...accepted].slice(0, 5);
      expectAttachments(drafts, draftKey, Math.max(expected, next.length));
      setFiles(next);
    }
  }

  function forgetMissingFiles() {
    expectAttachments(drafts, draftKey, files.length);
    refreshDraftStatus();
    composer.current?.focus();
  }

  function releaseConversationReservation() {
    delete drafts.pendingConversation;
    setError('');
    refreshDraftStatus();
  }

  function removeFile(index: number) {
    const next = files.filter((_, i) => index !== i);
    expectAttachments(drafts, draftKey, next.length + missing);
    setFiles(next);
  }

  return {
    editor,
    setEditor,
    files,
    setFiles,
    busy,
    error,
    setError,
    setRuntime,
    computer,
    setComputer,
    submitting,
    preparedFiles,
    pending,
    approval,
    composer,
    snapshot,
    runtimes,
    preferred,
    executor,
    target,
    targetWarning,
    draftKey,
    saved,
    missing,
    delivery,
    retryOnly,
    draft,
    latestDraft,
    setDraft,
    voice,
    canAttach,
    unknownDraft,
    work,
    clearDraft,
    resetComposer,
    selectFiles,
    forgetMissingFiles,
    releaseConversationReservation,
    removeFile,
  };
}

export type Composer = ReturnType<typeof useComposer>;
