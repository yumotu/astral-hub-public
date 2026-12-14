import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { PaDrafts } from '../pa-unsent-drafts';
import type { PaSheet } from '../PaHeader';
import { usePlanning, type Run } from '../pa-planning';
import type { Mode, Request } from './types';

export type WorkspaceSheet = PaSheet | { run: Run; room: string };

export function useWorkspacePlanning({
  request,
  prefScope,
  readingScope,
  available,
  mode,
  drafts,
  sheet,
  setSheet,
}: {
  request: Request;
  prefScope: string;
  readingScope: string;
  available: boolean;
  mode: Mode;
  drafts: PaDrafts;
  sheet?: WorkspaceSheet;
  setSheet: Dispatch<SetStateAction<WorkspaceSheet | undefined>>;
}) {
  const [planRequests] = useState(() => (drafts.planning ??= new Map()));
  const [focusDrafts] = useState(() => (drafts.focusDrafts ??= new Map()));
  const engine = usePlanning(
    request,
    JSON.stringify([prefScope, readingScope]),
    available && mode === 'conversation',
    planRequests,
  );
  const calendar = typeof sheet === 'object' ? sheet : undefined;
  const calendarActive =
    calendar && calendar.room === readingScope && calendar.run.id === engine.run?.id;
  useLayoutEffect(() => {
    if (calendar && !calendarActive) setSheet(undefined);
  }, [calendar, calendarActive]);
  return { engine, focusDrafts, calendar, calendarActive };
}
