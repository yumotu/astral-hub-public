import type { RefObject } from 'react';
import { CalendarDays, ChevronDown, History, Search, SquarePen } from 'lucide-react';
import { COMPACT_LAYOUT, useMediaQuery } from './use-media-query';
import { PaActivityButton } from './PaActivity';
import type { activityState } from './pa-agentcore';
import PaParticles, { type PaVisualState } from './PaParticles';
import './pa-header.css';

export type PaSheet = 'activity' | 'find' | 'conversations';
type Props = {
  visual: PaVisualState;
  status: string;
  available: boolean;
  activity: ReturnType<typeof activityState>;
  title: string;
  agendaStatus?: string;
  recallTrigger: RefObject<HTMLButtonElement | null>;
  onNavigation?: () => void;
  onOpen: (sheet: PaSheet) => void;
  onNew: () => void;
  newDisabled: boolean;
  onAgenda: (trigger: HTMLButtonElement) => void;
  onRecall: () => void;
};

export function PaHeader({
  visual,
  status,
  available,
  activity,
  title,
  agendaStatus,
  recallTrigger,
  onNavigation,
  onOpen,
  onNew,
  newDisabled,
  onAgenda,
  onRecall,
}: Props) {
  const compact = useMediaQuery(COMPACT_LAYOUT);
  const identity = (
    <>
      <PaParticles state={visual} foreground={available} />
      <span>星屿</span>
    </>
  );
  return (
    <header className="pa-header">
      {onNavigation ? (
        <button className="pa-identity" type="button" onClick={onNavigation} aria-label="打开导航">
          {identity}
        </button>
      ) : (
        <div className="pa-identity">{identity}</div>
      )}
      <button
        className="pa-room-trigger"
        type="button"
        onClick={() => onOpen('conversations')}
        aria-haspopup="dialog"
        aria-label="切换会话"
        aria-description={title}
      >
        <span>{title}</span>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </button>
      <span className="pa-status" role="status" data-state={visual}>
        {status}
      </span>
      <nav className="pa-tabs" aria-label="个人助理栏目">
        <PaActivityButton activity={activity} show={() => onOpen('activity')} />
        <button
          type="button"
          aria-label="查找对话"
          onClick={() => onOpen('find')}
          aria-haspopup="dialog"
          className="pa-find-trigger"
        >
          <Search size={18} strokeWidth={1.75} aria-hidden />
        </button>
        {!compact && (
          <button
            type="button"
            aria-label="新建对话"
            className="pa-new-trigger"
            onClick={onNew}
            disabled={newDisabled}
          >
            <SquarePen size={18} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        <button
          type="button"
          aria-label="日程"
          aria-description={agendaStatus || undefined}
          aria-haspopup="dialog"
          data-has-draft={!!agendaStatus || undefined}
          onClick={(e) => onAgenda(e.currentTarget)}
        >
          <CalendarDays size={18} strokeWidth={1.75} aria-hidden />
          <span>{agendaStatus ? '日程·' + agendaStatus : '日程'}</span>
        </button>
        <button
          ref={recallTrigger}
          type="button"
          aria-label="回忆"
          onClick={onRecall}
          aria-haspopup="dialog"
        >
          <History size={18} strokeWidth={1.75} aria-hidden />
          <span>回忆</span>
        </button>
      </nav>
    </header>
  );
}
