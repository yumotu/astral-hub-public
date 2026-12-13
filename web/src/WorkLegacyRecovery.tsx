import { useLayoutEffect, useRef, useState } from 'react';
import { api } from './data';
import { ChatFiles } from './ChatFiles';
import {
  ConversationTargetDialog,
  useUnifiedConversations,
  type NativeConversationRef,
} from './UnifiedConversations';
import type { OutboxRow } from './message-outbox';
import type { Settings } from './types';
import { serverIdentity } from './session';
import { computerChatStorageKey } from '../../shared/assistant-target.mjs';

import {
  archiveRows,
  matchesArchiveRecord,
  validArchiveFile,
  type ArchiveRecord,
} from './pa-archive';

function savedRows(settings: Settings, owner: string, ref: NativeConversationRef) {
  const { deviceId, projectId, backend } = ref.runtime;
  if (backend !== 'pi' || ref.origin === 'remote') return [];
  const storage = { getItem: (key: string) => sessionStorage.getItem(key) };
  if (ref.origin === 'computer') {
    if (!deviceId || !projectId) return [];
    return archiveRows(storage, serverIdentity(settings), owner, ref.nativeId, {
      deviceId,
      projectId,
    });
  }
  return archiveRows(storage, serverIdentity(settings), owner, ref.nativeId);
}

type LegacyDraft = { input: string; staged: OutboxRow['files']; pending: string | null };

function savedComputerDraft(
  settings: Settings,
  owner: string,
  ref: NativeConversationRef,
): LegacyDraft | undefined {
  if (ref.origin !== 'computer' || !ref.runtime.deviceId || !ref.runtime.projectId) return;
  try {
    const key = computerChatStorageKey(
      serverIdentity(settings),
      owner,
      ref.runtime.deviceId,
      ref.runtime.projectId,
    );
    const input = sessionStorage.getItem(key + ':draft:' + ref.nativeId) || '';
    const files: unknown = JSON.parse(
      sessionStorage.getItem(key + ':attachments:' + ref.nativeId) || '[]',
    );
    const staged = Array.isArray(files) ? files.filter(validArchiveFile) : [];
    if (input || staged.length) return { input, staged, pending: null };
  } catch {
    /* A damaged browser draft must not prevent reading saved conversation history. */
  }
}

/** Reads the former outbox without creating a dispatcher or exposing a retry action. */
type RecoveryProps = {
  settings: Settings;
  segment: NativeConversationRef;
  draft?: LegacyDraft;
  manage?: () => void;
};
export function WorkLegacyRecovery(props: RecoveryProps) {
  const { settings, segment } = props;
  const model = useUnifiedConversations()!;
  if (segment.origin === 'remote' || segment.runtime.backend !== 'pi') return null;
  const scope = JSON.stringify([
    serverIdentity(settings),
    model.owner,
    segment.origin,
    segment.nativeId,
    segment.runtime.deviceId,
    segment.runtime.projectId,
  ]);
  return <LegacyPanel key={scope} {...props} />;
}

function LegacyPanel({ settings, segment, draft: inMemoryDraft, manage }: RecoveryProps) {
  const model = useUnifiedConversations()!;
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [recover, setRecover] = useState('');
  const lifetime = useRef<AbortController | null>(null);
  const rows = savedRows(settings, model.owner, segment);
  const draft = inMemoryDraft ?? savedComputerDraft(settings, model.owner, segment);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, []);

  async function lookup(row: OutboxRow) {
    const id = row.payload.id;
    const controller = lifetime.current;
    if (!controller || checks[id] === '正在核对…') return;
    setChecks((old) => ({ ...old, [id]: '正在核对…' }));
    try {
      const path = segment.origin === 'computer' ? '/relay/jobs/' : '/pi/tasks/';
      const result = await api<{ task?: ArchiveRecord; job?: ArchiveRecord }>(
        settings,
        path + id,
        undefined,
        undefined,
        false,
        {
          fresh: true,
          signal: controller.signal,
        },
      );
      const entry = segment.origin === 'computer' ? result.job : result.task;
      if (!entry || !matchesArchiveRecord(row, entry)) throw Error('回执与原会话不匹配。');
      if (!controller.signal.aborted)
        setChecks((old) => ({
          ...old,
          [id]:
            entry.status === 'done'
              ? '已确认原任务完成。'
              : entry.status === 'interrupted'
                ? '原任务已中断，结果待核对。'
                : '已找到原任务记录。请查看旧对话历史。',
        }));
    } catch {
      if (!controller.signal.aborted)
        setChecks((old) => ({ ...old, [id]: '未取得明确回执，请核对旧会话历史。' }));
    }
  }

  if (!draft && !rows.length) return null;
  return (
    <section className="work-assistant-legacy-draft" aria-label="Pi 草稿与送达核对">
      <h2>Pi 草稿与送达核对</h2>
      {draft && (
        <>
          {draft.input && <p>{draft.input}</p>}
          <ChatFiles settings={settings} conversation={segment.nativeId} files={draft.staged} />
          {!!draft.input && !draft.pending && (
            <button className="secondary" type="button" onClick={() => setRecover(draft.input)}>
              将文字草稿带入 DPH
            </button>
          )}
        </>
      )}
      {rows.map((row) => {
        const id = row.payload.id;
        const knownUnsent = row.status === 'held' || row.status === 'rejected';
        return (
          <details key={id}>
            <summary>{knownUnsent ? '未发送的旧消息' : '旧消息送达核对'}</summary>
            <p>{row.payload.input}</p>
            <ChatFiles settings={settings} conversation={segment.nativeId} files={row.files} />
            {knownUnsent && row.payload.input ? (
              <button
                className="secondary"
                type="button"
                onClick={() => setRecover(row.payload.input)}
              >
                将文字草稿带入 DPH
              </button>
            ) : (
              <button
                className="secondary"
                type="button"
                disabled={checks[id] === '正在核对…'}
                onClick={() => void lookup(row)}
              >
                查询旧回执
              </button>
            )}
            {checks[id] && <p role="status">{checks[id]}</p>}
          </details>
        );
      })}
      {recover && (
        <ConversationTargetDialog
          title="将旧草稿带入 DPH"
          close={() => setRecover('')}
          manage={manage}
          submit={(target) => model.create(target, { text: recover })}
        >
          <p className="field-help">附件留在旧会话。需要使用时，请在 DPH 对话重新添加。</p>
        </ConversationTargetDialog>
      )}
    </section>
  );
}
