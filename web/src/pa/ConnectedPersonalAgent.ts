import { createElement as h } from 'react';
import { PaHeader } from '../PaHeader';
import { PaDock } from './dock';
import { PaSheets } from './sheets';
import { PaStream } from './stream';
import { useWorkspace } from './workspace';
import type { PaProps } from './types';

export default function ConnectedPersonalAgent(props: PaProps) {
  const workspace = useWorkspace(props);
  const { available, view, activity } = workspace;
  const { visual } = workspace.assistant;
  const { agendaStatus } = workspace.agenda;
  const { status, roomTitle, openSheet, recallTrigger } = workspace.navigation;
  return h(
    'section',
    { className: 'pa-page pa-conversation', 'aria-label': 'Personal Agent', 'data-view': view },
    h(
      'div',
      { className: 'pa-layout' },
      h(PaHeader, {
        visual,
        available,
        activity,
        agendaStatus,
        recallTrigger,
        shellActions: props.shellActions,
        status: status === '空闲' ? '' : status,
        title: roomTitle,
        onNavigation: props.onOpenNavigation,
        onOpen: openSheet,
      }),
      h(PaStream, { workspace }),
      h(PaDock, { workspace }),
      h(PaSheets, { workspace }),
    ),
  );
}
