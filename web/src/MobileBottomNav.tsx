import { Sparkles, CalendarDays, Ellipsis, MessageSquare, Orbit, type LucideIcon } from 'lucide-react';
import type { CSSProperties, JSX } from 'react';
import { EXPLORE_PAGE, type ShellPage } from './app-entry';

export type MobileBottomNavProps = {
  page: ShellPage;
  moreOpen: boolean;
  unread: { social: number; mail: number; superagent: number };
  onNavigate: (page: ShellPage) => void;
  onMore: () => void;
};

type Tab = { page: ShellPage; label: string; icon: LucideIcon };

/** The pinned tabs. Every other page is reached through 「更多」. */
const TABS: readonly Tab[] = [
  { page: 'personal-agent', label: 'PA', icon: Sparkles },
  { page: 'pi', label: '助手', icon: MessageSquare },
  { page: EXPLORE_PAGE, label: '探索', icon: Orbit },
  { page: 'workspace', label: '工作台', icon: CalendarDays },
];
const MORE = TABS.length;
const COLUMN_COUNT = MORE + 1;

/** The tab that stands for `page`: a pinned tab, or 「更多」 for everything else. */
function pageTab(page: ShellPage): number {
  const index = TABS.findIndex((tab) => tab.page === page || (page === 'superagent' && tab.page === 'personal-agent'));
  return index < 0 ? MORE : index;
}

/** Unread count shown on 「更多」: contacts and mail. Negative, missing and non-finite values count as 0. */
function moreUnread(unread: MobileBottomNavProps['unread']): number {
  return (['social', 'mail'] as const).reduce((sum, key) => {
    const count = Number(unread?.[key]);
    return sum + (Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0);
  }, 0);
}

/** The SuperAgent tab only shows whether there is anything new; the count itself stays on its page. */
function superagentHasUnread(unread: MobileBottomNavProps['unread']): boolean {
  const count = Number(unread?.superagent);
  return Number.isFinite(count) && count > 0;
}

/**
 * Bottom navigation for viewports up to 768px. The styles live in
 * mobile-navigation.css, next to the drawers that stop above this bar.
 *
 * `aria-current="page"` always follows the real page. While the sidebar drawer
 * is open the highlight moves to 「更多」 and the drawer state is exposed with
 * `aria-expanded`, so both facts stay readable without contradicting each other.
 */
export function MobileBottomNav({
  page,
  moreOpen,
  unread,
  onNavigate,
  onMore,
}: MobileBottomNavProps): JSX.Element {
  const current = pageTab(page);
  const highlighted = moreOpen ? MORE : current;
  const unreadCount = moreUnread(unread);
  const superagentUnread = superagentHasUnread(unread);
  const superagentCount = Number(unread?.superagent) || 0;
  return (
    <nav
      className="mobile-bottom-nav"
      aria-label="底部导航"
      style={{
        '--active-index': highlighted,
        gridTemplateColumns: `repeat(${COLUMN_COUNT}, minmax(0, 1fr))`,
      } as CSSProperties}
    >
      <span className="tab-pill" aria-hidden="true" style={{ width: `calc((100% - 8px) / ${COLUMN_COUNT})` }} />
      {TABS.map(({ page: target, label, icon: Icon }, index) => (
        <button
          key={target}
          type="button"
          className="tab ui-pressable"
          aria-current={index === current ? 'page' : undefined}
          aria-label={
            index === 0
              ? superagentUnread ? `Personal Agent，${superagentCount > 99 ? '99+' : superagentCount} 条未读` : 'Personal Agent'
              : undefined
          }
          data-active={index === highlighted ? '' : undefined}
          onClick={() => onNavigate(target)}
        >
          <Icon className="tab-icon" size={22} aria-hidden="true" />
          <span className="tab-label">{label}</span>
          {index === 0 && superagentUnread && <span className="tab-dot" aria-hidden="true" />}
        </button>
      ))}
      <button
        type="button"
        className="tab ui-pressable"
        aria-label={unreadCount > 0 ? `更多，${unreadCount} 条未读` : undefined}
        aria-expanded={moreOpen}
        aria-current={current === MORE ? 'page' : undefined}
        data-active={highlighted === MORE ? '' : undefined}
        onClick={onMore}
      >
        <Ellipsis className="tab-icon" size={22} aria-hidden="true" />
        <span className="tab-label">更多</span>
        {unreadCount > 0 && (
          <span className="tab-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
    </nav>
  );
}
