import { Fragment, Suspense, createElement as h, lazy } from 'react';
import { PaMessage } from '../PaMessage';
import { HubReply } from '../PaHub';
import { PiReplyCaptureAction } from '../CaptureInbox';
import { CopyButton } from '../CopyButton';
import { deliveryState } from '../pa-agentcore';
import { taskLabel } from '../pi-tasks';
import type { PiTurn } from '../types';
import { actions, button, message } from './ui';
import type { Workspace } from './workspace';

const ChatFiles = lazy(() =>
  import('../ChatFiles').then(({ ChatFiles }) => ({ default: ChatFiles })),
);

export function renderHistory(workspace: Workspace) {
  const {
    settings,
    mode,
    delegation,
    reading,
    records,
    available,
    hub,
    conversation,
    rooms,
    composing,
    submissions,
    archive,
    outbox,
  } = workspace;
  const { lookups, native, legacy, currentNative } = rooms;
  const { knownTurns, turns, remainingTasks, sendingRows, blocked } = conversation;
  const { busy } = composing;
  const { checkReceipt, takeDraft } = submissions;

  function attachments(items: PiTurn['attachments']) {
    return items?.length && currentNative
      ? h(
          Suspense,
          { fallback: h('small', null, items.map((item) => item.name).join('、')) },
          h(ChatFiles, { files: items, settings, conversation: currentNative }),
        )
      : null;
  }

  const inlineResults = (after: string) =>
    available &&
    lookups
      .filter((row) => row.after === after || (!after && !knownTurns.has(row.after)))
      .map((row) =>
        h(
          Fragment,
          { key: row.id },
          message('user', row.input),
          h(HubReply, { kind: row.kind, hub }),
        ),
      );
  return mode === 'delegate'
    ? h(
        'div',
        { className: 'pa-messages', 'aria-label': '委派记录' },
        delegation.messages.map((item) =>
          h(
            'div',
            { key: item.id, className: 'pa-messages', 'data-receipt': item.id, tabIndex: -1 },
            h(
              PaMessage,
              {
                role: item.role,
                text: reading.highlight(item.id, item.role, item.text),
                completed: item.createdAt,
              },
              item.attachments?.length ? h('small', null, item.attachments.join('、')) : null,
              item.state === 'unknown' &&
                actions(button('核对原回执', () => checkReceipt(item), { disabled: !!busy })),
              item.taskId &&
                delegation.tasks.some(({ id }) => id === item.taskId) &&
                actions(
                  button('查看任务', () => {
                    delegation.selectTask(item.taskId!);
                    requestAnimationFrame(() =>
                      document.getElementById('pa-current-task')?.focus(),
                    );
                  }),
                ),
            ),
          ),
        ),
      )
    : h(
        'div',
        { className: 'pa-messages', 'aria-label': '持续对话记录' },
        records.hasOlder &&
          actions(
            button(
              records.loading ? '读取中…' : records.failed ? '重试加载更早对话' : '加载更早对话',
              records.load,
              { disabled: records.loading },
            ),
          ),
        inlineResults(''),
        turns.map(({ turn, task: run }) =>
          h(
            'article',
            { key: turn.id, className: 'pa-messages', 'data-turn': turn.id, tabIndex: -1 },
            message(
              'user',
              reading.highlight(turn.id, 'user', turn.input),
              attachments(turn.attachments),
            ),
            turn.supplements?.map((extra) =>
              extra.attachments?.length
                ? h(
                    'div',
                    { key: extra.id, className: 'pa-message', 'data-role': 'supplement' },
                    h('small', null, '我的补充'),
                    attachments(extra.attachments),
                  )
                : null,
            ),
            h(
              PaMessage,
              {
                role: 'assistant',
                text: reading.highlight(turn.id, 'assistant', turn.output),
                completed: run?.finishedAt,
                asked: turn.createdAt,
              },
              attachments(turn.artifacts),
              !!turn.output?.trim() &&
                (!run || run.status === 'done') &&
                h(CopyButton, {
                  text: turn.output,
                  label: '复制星屿回复',
                  assistant: true,
                }),
              currentNative &&
                (!run || run.status === 'done') &&
                h(PiReplyCaptureAction, {
                  source: native ? 'pa' : 'pi',
                  className: 'pa-save-reply',
                  conversation: currentNative,
                  turn: turn.id,
                  text: turn.output,
                }),
              run && run.status !== 'done' && h('small', { role: 'status' }, taskLabel(run)),
              run?.status === 'error' && run.error && h('small', null, run.error),
            ),
            inlineResults(turn.id),
          ),
        ),
        remainingTasks.map((item) =>
          h(
            'article',
            { key: item.id, className: 'pa-messages', 'data-turn': item.id, tabIndex: -1 },
            message(
              'user',
              reading.highlight(item.id, 'user', item.input),
              attachments(item.attachmentFiles),
            ),
            message('assistant', '', h('small', { role: 'status' }, taskLabel(item))),
            inlineResults(item.id),
          ),
        ),
        sendingRows.map((row) =>
          h(
            'article',
            {
              key: row.payload.id,
              className: 'pa-messages pa-pending-turn',
              'data-turn': row.payload.id,
              tabIndex: -1,
            },
            message(
              'user',
              reading.highlight(row.payload.id, 'user', row.payload.input),
              attachments(row.files),
            ),
            message(
              'assistant',
              '',
              h('small', { role: 'status' }, deliveryState(row, blocked).label),
              (row.status === 'unknown' || row.status === 'rejected') &&
                row.error &&
                h('small', null, row.error),
              legacy &&
                row.payload.input &&
                h(CopyButton, { text: row.payload.input, label: '复制旧消息' }),
              native &&
                (row.status === 'rejected' ||
                  ((row.status === 'queued' || row.status === 'held') && !row.retrying)) &&
                actions(
                  button(
                    row.payload.attachments.length ? '取回正文和附件' : '取回到输入框',
                    () => takeDraft(row),
                    { disabled: !!busy },
                  ),
                ),
              row.status === 'unknown' &&
                actions(
                  button(
                    '核对发送结果',
                    () => void (legacy ? archive.lookup(row) : outbox.reconcile(row.payload.id)),
                    { className: 'pa-verify-delivery' },
                  ),
                  !legacy && button('原编号重试', () => outbox.retry(row.payload.id)),
                ),
              !legacy &&
                row.status === 'rejected' &&
                actions(button('重试发送', () => void outbox.retry(row.payload.id))),
            ),
            inlineResults(row.payload.id),
          ),
        ),
      );
}
