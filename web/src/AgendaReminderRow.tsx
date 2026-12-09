import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Bell, BellOff, RefreshCw, X } from 'lucide-react';
import './agenda-reminder.css';

export type AgendaReminderStatus = 'off' | 'syncing' | 'synced' | 'empty' | 'denied' | 'failed';

export type AgendaReminderSnapshot = {
  status: AgendaReminderStatus;
  enabled: boolean;
  preview: boolean;
  globalPreview: boolean;
  count: number;
  syncedAt: number | null;
  display: string;
  exact: string;
  error: string;
};

export type AgendaReminderRowProps = {
  snapshot: AgendaReminderSnapshot;
  busy: boolean;
  onEnable: (enabled: boolean) => void;
  onPreview: (preview: boolean) => void;
  onSync: () => void;
  onNotificationSettings: () => void;
  onExactSettings: () => void;
  calendarReminder: boolean;
  onDisableCalendarReminder: () => void;
};

function formatSyncedAt(syncedAt: number | null, now = Date.now()) {
  if (syncedAt === null || !Number.isFinite(syncedAt) || syncedAt > now) return '';
  const diff = now - syncedAt;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const target = new Date(syncedAt);
  const current = new Date(now);
  const two = (value: number) => String(value).padStart(2, '0');
  const clock = `${two(target.getHours())}:${two(target.getMinutes())}`;
  const sameDay =
    target.getFullYear() === current.getFullYear() &&
    target.getMonth() === current.getMonth() &&
    target.getDate() === current.getDate();
  return sameDay ? clock : `${two(target.getMonth() + 1)}/${two(target.getDate())} ${clock}`;
}

function isDeniedState(value: string) {
  return value !== '' && value !== 'granted' && value !== 'unknown';
}

export function AgendaReminderRow({
  snapshot,
  busy,
  onEnable,
  onPreview,
  onSync,
  onNotificationSettings,
  onExactSettings,
  calendarReminder,
  onDisableCalendarReminder,
}: AgendaReminderRowProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const titleId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  useEffect(() => {
    if (!settingsOpen) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        triggerRef.current?.focus();
      }
      return;
    }
    wasOpenRef.current = true;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSettings();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, closeSettings]);

  const count = Number.isFinite(snapshot.count) && snapshot.count > 0 ? Math.floor(snapshot.count) : 0;
  const syncedWord = formatSyncedAt(snapshot.syncedAt);
  const errorText = snapshot.error.trim();
  const actionBusy = busy || snapshot.status === 'syncing';
  const displayDenied = snapshot.status === 'denied' || isDeniedState(snapshot.display);
  const displayGranted = !displayDenied && snapshot.display === 'granted';
  const exactDenied = isDeniedState(snapshot.exact);
  const exactGranted = snapshot.exact === 'granted';

  const activeFeature = snapshot.enabled && snapshot.status !== 'off' && snapshot.status !== 'denied';
  const showDeniedNotice = snapshot.status === 'denied';
  const showFailedNotice = snapshot.status === 'failed';
  const showExactNotice = activeFeature && exactDenied;
  const showDuplicateNotice = activeFeature && calendarReminder;

  const summary = (() => {
    switch (snapshot.status) {
      case 'off':
        return {
          tone: 'muted' as const,
          badge: '已关闭',
          badgeClass: '',
          icon: <BellOff size={15} />,
          iconClass: 'is-muted',
          text: '未开启本机定时提醒。开启后，会在联网同步时把未来 7 天带具体时间的日程与待办登记到本机。',
          textClass: '',
        };
      case 'syncing':
        return {
          tone: 'default' as const,
          badge: '同步中',
          badgeClass: 'is-info',
          icon: <RefreshCw size={15} />,
          iconClass: 'is-syncing',
          text: '正在同步未来 7 天带时间事项到本机…',
          textClass: '',
        };
      case 'denied':
        return {
          tone: 'danger' as const,
          badge: '通知权限已拒绝',
          badgeClass: 'is-danger',
          icon: <BellOff size={15} />,
          iconClass: 'is-danger',
          text: '系统通知权限未开启，本机无法弹出提醒。请在系统设置中允许星屿发送通知。',
          textClass: 'is-danger',
        };
      case 'failed':
        return {
          tone: 'warn' as const,
          badge: '同步失败',
          badgeClass: 'is-warn',
          icon: <AlertTriangle size={15} />,
          iconClass: 'is-warn',
          text: '未能完成本次同步或清理；本机提醒的实际状态尚未确认，请检查权限和网络后重试。',
          textClass: 'is-warn',
        };
      case 'empty':
        return {
          tone: exactDenied ? ('warn' as const) : ('default' as const),
          badge: exactDenied ? '暂无待提醒 · 非精确' : '暂无待提醒',
          badgeClass: exactDenied ? 'is-warn' : '',
          icon: exactDenied ? <AlertTriangle size={15} /> : <Bell size={15} />,
          iconClass: exactDenied ? 'is-warn' : '',
          text: `已启用 · 未来 7 天暂无带具体时间的未完成事项${syncedWord ? `（上次同步 ${syncedWord}）` : ''}。`,
          textClass: '',
        };
      case 'synced':
        return exactDenied
          ? {
              tone: 'warn' as const,
              badge: `已登记 ${count} 条 · 非精确`,
              badgeClass: 'is-warn',
              icon: <AlertTriangle size={15} />,
              iconClass: 'is-warn',
              text: `已按非精确方式登记 ${count} 条提醒${syncedWord ? `（${syncedWord}）` : ''}。未授权精确闹钟，到点可能延迟，无法保证准点送达。`,
              textClass: 'is-warn',
            }
          : {
              tone: 'default' as const,
              badge: `已登记 ${count} 条`,
              badgeClass: 'is-ok',
              icon: <Bell size={15} />,
              iconClass: '',
              text: `已同步未来 7 天带时间事项${syncedWord ? `（${syncedWord}）` : ''} · ${snapshot.preview && snapshot.globalPreview ? '通知显示标题' : '通知隐藏详情'}。`,
              textClass: '',
            };
    }
  })();

  const cardTone = summary.tone === 'danger'
    ? 'danger'
    : summary.tone === 'warn' || showExactNotice || showDuplicateNotice
      ? 'warn'
      : 'default';

  const multiRowActions = snapshot.status === 'off';

  return (
    <>
      <section
        className="sa-rem-card"
        data-status={snapshot.status}
        data-tone={cardTone}
        aria-label="手机本地提醒状态"
      >
        <div className="sa-rem-row">
          <span className={`sa-rem-icon ${summary.iconClass}`.trim()} aria-hidden="true">
            {summary.icon}
          </span>
          <div className="sa-rem-copy">
            <div className="sa-rem-title-line">
              <strong>手机本地提醒</strong>
              <span className={`sa-rem-badge ${summary.badgeClass}`.trim()}>{summary.badge}</span>
            </div>
            <small role="status" className={summary.textClass || undefined}>
              {summary.text}
            </small>
          </div>
          <div className={`sa-rem-row-actions${multiRowActions ? ' has-multi' : ''}`}>
            {snapshot.status === 'off' && (
              <button
                type="button"
                className="sa-rem-btn is-primary"
                disabled={actionBusy}
                onClick={() => onEnable(true)}
              >
                开启
              </button>
            )}
            <button
              ref={triggerRef}
              type="button"
              className="sa-rem-btn"
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen(true)}
            >
              设置
            </button>
          </div>
        </div>

        {showDeniedNotice && (
          <div className="sa-rem-notice is-danger" role="alert">
            <div className="sa-rem-notice-head">
              <AlertTriangle size={14} aria-hidden="true" />
              <div className="sa-rem-notice-body">
                <span>系统通知权限已拒绝，本机无法弹出任何提醒。请在系统设置中允许星屿发送通知，返回后重新同步。</span>
                {errorText && <p className="sa-rem-notice-detail">{errorText}</p>}
              </div>
            </div>
            <div className="sa-rem-notice-actions">
              <button
                type="button"
                className="sa-rem-btn is-sm is-primary"
                disabled={busy}
                onClick={onNotificationSettings}
              >
                去系统设置
              </button>
              <button
                type="button"
                className="sa-rem-btn is-sm"
                disabled={actionBusy}
                onClick={onSync}
              >
                <RefreshCw size={12} aria-hidden="true" />
                重新同步
              </button>
            </div>
          </div>
        )}

        {showFailedNotice && (
          <div className="sa-rem-notice is-warn" role="status">
            <div className="sa-rem-notice-head">
              <AlertTriangle size={14} aria-hidden="true" />
              <div className="sa-rem-notice-body">
                <span>
                  本次同步或清理未完成，不能确认手机中提醒的实际状态。应用关闭期间，其他设备或管家的变化不会自动同步到本机。
                </span>
                {errorText && <p className="sa-rem-notice-detail" role="alert">错误信息：{errorText}</p>}
              </div>
            </div>
            <div className="sa-rem-notice-actions">
              <button
                type="button"
                className="sa-rem-btn is-sm is-primary"
                disabled={actionBusy}
                onClick={onSync}
              >
                <RefreshCw size={12} aria-hidden="true" />
                重试同步
              </button>
            </div>
          </div>
        )}

        {showExactNotice && (
          <div className="sa-rem-notice is-warn" role="status">
            <div className="sa-rem-notice-head">
              <AlertTriangle size={14} aria-hidden="true" />
              <div className="sa-rem-notice-body">
                <span>
                  未授权「闹钟和提醒」精确权限。到点提醒将改用非精确方式，<strong>可能被系统延迟，无法保证准点送达</strong>。
                </span>
              </div>
            </div>
            <div className="sa-rem-notice-actions">
              <button
                type="button"
                className="sa-rem-btn is-sm is-primary"
                disabled={busy}
                onClick={onExactSettings}
              >
                去授权精确闹钟
              </button>
            </div>
          </div>
        )}

        {showDuplicateNotice && (
          <div className="sa-rem-notice is-warn" role="status">
            <div className="sa-rem-notice-head">
              <AlertTriangle size={14} aria-hidden="true" />
              <div className="sa-rem-notice-body">
                <span>
                  已同时开启「手机日历自带提醒」与「星屿本地提醒」，同一日程<strong>可能收到两次重复提醒</strong>。建议保留其中一种。
                </span>
              </div>
            </div>
            <div className="sa-rem-notice-actions">
              <button
                type="button"
                className="sa-rem-btn is-sm"
                disabled={actionBusy}
                onClick={onDisableCalendarReminder}
              >
                关闭日历自带提醒
              </button>
            </div>
          </div>
        )}
      </section>

      {settingsOpen && (
        <div
          className="sa-rem-sheet-overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeSettings();
          }}
        >
          <div
            className="sa-rem-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
          >
            <div className="sa-rem-sheet-header">
              <h3 id={titleId}>手机本地提醒设置</h3>
              <button
                ref={closeButtonRef}
                type="button"
                className="sa-rem-btn is-sm is-icon"
                aria-label="关闭"
                onClick={closeSettings}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <label className="sa-rem-check-line">
              <input
                type="checkbox"
                checked={snapshot.enabled}
                disabled={actionBusy}
                onChange={(event) => onEnable(event.target.checked)}
              />
              <span>
                启用手机本地定时提醒
                <small>联网同步时将未来 7 天带具体时间的日程和待办登记为本机通知；关闭后会清除本机已登记的提醒。</small>
              </span>
            </label>

            {snapshot.enabled && calendarReminder && (
              <div className="sa-rem-notice is-warn" role="status">
                <div className="sa-rem-notice-head">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <div className="sa-rem-notice-body">
                    <span>手机日历也开启了自带提醒，同一日程可能收到两次重复提醒。</span>
                  </div>
                </div>
                <div className="sa-rem-notice-actions">
                  <button
                    type="button"
                    className="sa-rem-btn is-sm"
                    disabled={actionBusy}
                    onClick={onDisableCalendarReminder}
                  >
                    关闭日历自带提醒
                  </button>
                </div>
              </div>
            )}

            <p className="sa-rem-sheet-section">同步与登记状态</p>
            <div className="sa-rem-summary-box" role="status">
              <div className="sa-rem-summary-head">
                <strong>
                  {snapshot.status === 'off'
                    ? '本机未登记提醒'
                    : snapshot.status === 'syncing'
                      ? '正在同步本机提醒…'
                      : snapshot.status === 'failed'
                        ? '本机提醒状态尚未确认'
                        : `当前本机登记 ${count} 条提醒`}
                </strong>
                <span className={`sa-rem-badge ${summary.badgeClass}`.trim()}>{summary.badge}</span>
              </div>
              <small>上次同步：{syncedWord || '尚未同步'}</small>
              {snapshot.status === 'failed' && (
                <small>同步或清理未完成，请重试；不能确认设备上提醒的实际状态。</small>
              )}
              {errorText && (
                <p className="sa-rem-notice-detail" role="alert">
                  错误信息：{errorText}
                </p>
              )}
            </div>

            <p className="sa-rem-sheet-section">系统权限状态</p>
            <div className="sa-rem-perm-row">
              <div className="sa-rem-perm-copy">
                <strong>系统通知权限</strong>
                <small className={displayDenied ? 'is-danger' : undefined}>
                  {displayDenied
                    ? '未开启或已拒绝，本机无法弹出任何提醒。'
                    : displayGranted
                      ? '已允许星屿发送本地通知。'
                      : '尚未检测到通知权限状态，可在系统设置中确认。'}
                </small>
              </div>
              <button
                type="button"
                className={`sa-rem-btn is-sm${displayDenied ? ' is-primary' : ''}`}
                disabled={busy}
                onClick={onNotificationSettings}
              >
                {displayDenied ? '去开启' : '通知设置'}
              </button>
            </div>

            <div className="sa-rem-perm-row">
              <div className="sa-rem-perm-copy">
                <strong>闹钟和提醒（精确闹钟）</strong>
                <small className={exactDenied ? 'is-warn' : undefined}>
                  {exactDenied
                    ? '未授权。提醒仍会按非精确方式登记，但可能被系统延迟，无法保证准点送达。'
                    : exactGranted
                      ? '已授权，系统会尽量按设定时刻触发，但仍受省电与免打扰影响。'
                      : '尚未检测到精确闹钟权限状态，可在系统设置中查看。'}
                </small>
              </div>
              <button
                type="button"
                className={`sa-rem-btn is-sm${exactDenied ? ' is-primary' : ''}`}
                disabled={busy}
                onClick={onExactSettings}
              >
                {exactDenied ? '去授权' : '精确权限设置'}
              </button>
            </div>

            <p className="sa-rem-sheet-section">通知隐私</p>
            <label className="sa-rem-check-line">
              <input
                type="checkbox"
                checked={snapshot.preview}
                disabled={actionBusy}
                onChange={(event) => onPreview(event.target.checked)}
              />
              <span>
                通知栏显示事项标题
                <small>只有同时开启通知中心的「在系统通知中显示内容预览」，提醒才会显示事项标题；任一开关关闭时隐藏。</small>
              </span>
            </label>

            <div className="sa-rem-preview-card" aria-label="通知文案示意">
              <span className="sa-rem-preview-head">
                通知文案示意（{snapshot.preview && snapshot.globalPreview ? '显示标题' : '私密隐藏'}）
              </span>
              <strong>{snapshot.preview && snapshot.globalPreview ? '日程或待办标题' : '星屿'}</strong>
              <p>{snapshot.preview && snapshot.globalPreview ? '日程提醒' : '你有一条日程提醒'}</p>
            </div>

            <div className="sa-rem-sheet-footer">
              <button
                type="button"
                className="sa-rem-btn is-sm"
                disabled={actionBusy || (!snapshot.enabled && snapshot.status !== 'failed')}
                onClick={onSync}
              >
                <RefreshCw size={12} aria-hidden="true" />
                立即同步
              </button>
              <button
                type="button"
                className="sa-rem-btn is-sm is-primary"
                onClick={closeSettings}
              >
                完成
              </button>
            </div>

            <p className="sa-rem-sheet-section">使用边界与系统限制</p>
            <ul className="sa-rem-notes">
              <li>
                <strong>需提前联网同步：</strong>
                本机提醒仅覆盖联网同步时写入的未来 7 天计划；应用关闭期间，其他设备或管家新增、修改的事项不会自动同步到本机，需重新打开并联网同步。
              </li>
              <li>
                <strong>精确权限说明：</strong>
                未开启「闹钟和提醒」时，提醒会改用非精确方式，可能被系统推迟，无法保证准点送达。
              </li>
              <li>
                <strong>设备与系统限制：</strong>
                受系统省电策略、后台限制、设备重启、免打扰模式及音量设置影响，无法承诺一定送达、重启后恢复或提示音必响；关键事项建议配合系统闹钟使用。
              </li>
              <li>
                <strong>账号隔离：</strong>
                退出登录或切换账号时会尝试清理原账号的本机提醒；若系统取消失败，提醒可能残留，重新打开应用可重试。
              </li>
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
