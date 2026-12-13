import { useEffect, useRef, useState } from 'react';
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

const isID = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function savedRows(settings: Settings, owner: string, ref: NativeConversationRef) {
  try {
    const target =
      ref.origin === 'computer'
        ? JSON.stringify([ref.runtime.deviceId, ref.runtime.projectId])
        : 'server';
    const key = 'astral.outbox:' + JSON.stringify([serverIdentity(settings), owner, target]);
    const rows: unknown = JSON.parse(sessionStorage.getItem(key) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (row): row is OutboxRow =>
        row &&
        row.payload?.conversationId === ref.nativeId &&
        isID(row.payload.id) &&
        typeof row.payload.input === 'string' &&
        Array.isArray(row.files) &&
        ['queued', 'held', 'sending', 'accepted', 'unknown', 'rejected'].includes(row.status),
    );
  } catch {
    return [];
  }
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
    const staged = Array.isArray(files)
      ? files.filter(
          (file) =>
            isID(file?.id) && typeof file.name === 'string' && Number.isSafeInteger(file.bytes),
        )
      : [];
    if (input || staged.length) return { input, staged, pending: null };
  } catch {
    /* A damaged browser draft must not prevent reading saved conversation history. */
  }
}

/** Reads the former outbox without creating a dispatcher or exposing a retry action. */
export function WorkLegacyRecovery({
  settings,
  segment,
  draft: inMemoryDraft,
  manage,
}: {
  settings: Settings;
  segment: NativeConversationRef;
  draft?: LegacyDraft;
  manage?: () => void;
}) {
  const model = useUnifiedConversations()!;
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [recover, setRecover] = useState('');
  const lifetime = useRef<AbortController | null>(null);
  const rows = savedRows(settings, model.owner, segment);
  const draft = inMemoryDraft ?? savedComputerDraft(settings, model.owner, segment);
  useEffect(() => {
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
      const result = await api<{
        task?: { id: string; conversationId: string; status: string };
        job?: { id: string; conversationId: string; status: string };
      }>(settings, path + id, undefined, undefined, false, {
        fresh: true,
        signal: controller.signal,
      });
      const entry = result.task || result.job;
      if (!entry || entry.id !== id || entry.conversationId !== segment.nativeId)
        throw Error('回执与原会话不匹配。');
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
        const knownUnsent = !row.retrying && ['queued', 'held', 'rejected'].includes(row.status);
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
              <button className="secondary" type="button" onClick={() => void lookup(row)}>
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
