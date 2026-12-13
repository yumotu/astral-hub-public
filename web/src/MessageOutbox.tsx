import type { OutboxRow } from './message-outbox';

function summary(row: OutboxRow) {
  const input = row.payload.input?.trim().replace(/\s+/g, ' ') || '';
  const count = row.payload.attachments?.length || row.files?.length || 0;
  return [count ? `${count} 个附件` : '', input].filter(Boolean).join(' · ');
}

export function MessageOutbox({
  rows,
  retry,
  reconcile,
  restore,
}: {
  rows: OutboxRow[];
  retry: (id: string) => void;
  reconcile: (id: string) => Promise<void>;
  restore: (row: OutboxRow) => void;
}) {
  if (!rows.length) return null;
  const firstUnknown = rows.findIndex((row) => row.status === 'unknown');
  return (
    <div
      className="message-delivery-recovery"
      aria-live="polite"
      aria-label="消息投递"
      role="region"
    >
      {rows.map((row, index) => {
        if (row.status !== 'rejected' && row.status !== 'unknown') {
          const status =
            row.status === 'held'
              ? '已暂停，不会自动发送'
              : row.status === 'sending'
                ? '发送中'
                : row.status === 'accepted'
                  ? '已送达，等待任务同步'
                  : firstUnknown >= 0 && index > firstUnknown
                    ? '等待前一条消息核对送达'
                    : '本地排队';
          return (
            <div key={row.payload.id} className="delivery-preview">
              <strong>{status}</strong>
              {(row.status === 'queued' || row.status === 'held') && !row.retrying && (
                <button type="button" className="text-link" onClick={() => restore(row)}>
                  取回到输入框
                </button>
              )}
              <span>{summary(row)}</span>
            </div>
          );
        }
        return (
          <details key={row.payload.id}>
            <summary>
              {row.status === 'rejected' ? '消息未发送，点击处理' : '消息送达结果待核对'}
              <span>{summary(row)}</span>
            </summary>
            <p>{row.error || '请先查询送达状态，同一编号不会重复创建任务。'}</p>
            <div className="action-row">
              <button
                type="button"
                className="text-link"
                onClick={() => void reconcile(row.payload.id)}
              >
                查询送达
              </button>
              <button type="button" className="text-link" onClick={() => retry(row.payload.id)}>
                原编号重试
              </button>
              {row.status === 'rejected' && (
                <button type="button" className="text-link" onClick={() => restore(row)}>
                  放回输入框
                </button>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}
