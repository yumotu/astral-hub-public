import type { RefObject, ReactNode } from 'react';
import {
  CalendarDays,
  History,
  PanelLeft,
  Search,
  SquarePen,
  MessagesSquare,
  FolderOpen,
  Settings,
  Sun,
  Moon,
  Network,
} from 'lucide-react';
import { useTheme } from './Theme';
import { COMPACT_LAYOUT, useMediaQuery } from './use-media-query';
import type { activityState } from './pa-agentcore';
import PaParticles, { type PaVisualState } from './PaParticles';
import './pa-header.css';
export type PaSheet = 'activity' | 'find' | 'conversations' | 'settings' | 'resources' | 'brief';
type Props = {
  shellActions?: ReactNode;
  visual: PaVisualState;
  status: string;
  available: boolean;
  activity: ReturnType<typeof activityState>;
  title: string;
  agendaStatus?: string;
  recallTrigger: RefObject<HTMLButtonElement | null>;
  onNavigation?: () => void;
  onOpen: (sheet: PaSheet) => void;
};
export function PaHeader({
  visual,
  shellActions,
  status,
  available,
  activity,
  title,
  agendaStatus,
  recallTrigger,
  onNavigation,
  onOpen,
}: Props) {
  const compact = useMediaQuery(COMPACT_LAYOUT);
  return (
    <header className="pa-header">
      {compact && onNavigation && (
        <button
          className="pa-navigation"
          aria-label="打开导航"
          type="button"
          onClick={onNavigation}
        >
          <PanelLeft size={19} aria-hidden />
        </button>
      )}
      <button
        type="button"
        ref={recallTrigger}
        className="pa-identity pa-activity-entry"
        aria-haspopup="dialog"
        aria-label="星屿，查看活动"
        aria-description={[
          title,
          activity.open.length + ' 项未结束',
          activity.needsAction + ' 项需要处理',
          agendaStatus,
        ]
          .filter(Boolean)
          .join('，')}
        onClick={() => onOpen('activity')}
      >
        <PaParticles state={visual} foreground={available} />
        <strong>星屿</strong>
        {activity.needsAction > 0 && <i aria-hidden />}
      </button>
      <span className="pa-status" role="status" data-state={visual}>
        {status}
      </span>
      {shellActions}
      <button
        type="button"
        className="pa-materials-entry"
        aria-label="打开对话资料"
        aria-haspopup="dialog"
        onClick={() => onOpen('resources')}
      >
        <FolderOpen size={19} strokeWidth={1.75} aria-hidden />
        <span aria-hidden>资料</span>
      </button>
    </header>
  );
}
type ToolProps = {
  onOpen: Props['onOpen'];
  onNew: () => void;
  newDisabled: boolean;
  onAgenda: () => void;
  onRecall: () => void;
  agendaStatus?: string;
  title: string;
};
export function PaTools({
  onOpen,
  onNew,
  newDisabled,
  onAgenda,
  onRecall,
  agendaStatus,
  title,
}: ToolProps) {
  return (
    <nav className="pa-tools" aria-label="对话工具">
      <button type="button" onClick={() => onOpen('resources')}>
        <FolderOpen />
        对话资料
      </button>
      <button type="button" onClick={onAgenda} aria-label="日程" aria-description={agendaStatus}>
        <CalendarDays />
        日程{agendaStatus ? <small>{agendaStatus}</small> : null}
      </button>
      <button type="button" onClick={onRecall}>
        <History />
        回忆
      </button>
      <button type="button" onClick={() => onOpen('brief')}>
        <Sun />
        今日简报
      </button>
      <button type="button" onClick={() => onOpen('find')}>
        <Search />
        查找对话
      </button>
      <button type="button" onClick={() => onOpen('conversations')} aria-label="切换会话">
        <MessagesSquare />
        切换会话<small>{title}</small>
      </button>
      <button type="button" onClick={onNew} disabled={newDisabled}>
        <SquarePen />
        新建对话
      </button>
      <button type="button" onClick={() => onOpen('settings')}>
        <Settings />
        设置
      </button>
    </nav>
  );
}

export function PaQuickSettings({ connect }: { connect: () => void }) {
  const { appearance, toggle } = useTheme();
  const Icon = appearance === 'dark' ? Sun : Moon;
  return (
    <div className="pa-small-settings">
      <button type="button" onClick={toggle} className="global-theme-toggle">
        <Icon size={16} aria-hidden />
        {appearance === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
      </button>
      <button type="button" onClick={connect}>
        <Network size={16} aria-hidden />
        连接设置
      </button>
    </div>
  );
}
