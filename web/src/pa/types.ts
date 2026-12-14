import type { PaRequest, PaTimelineItem, PersonalAgentPageProps } from '../PersonalAgentPage';
import type { DelegatedTask } from '../SuperAgentCaretaker';
import type { Settings } from '../types';
export type { PaRequest as Request, PaTimelineItem as Item };

export type Kind = PaTimelineItem['kind'];
export type Source = PaTimelineItem['sourceRef']['type'];
export type View = 'home' | 'chronicle';
export type Mode = 'conversation' | 'delegate';
export type Sources = Partial<Record<Source, 'ok' | 'unavailable'>>;
export type Home = { asOf: string; cards: PaTimelineItem[]; sources: Sources };
export type Timeline = {
  asOf: string;
  items: PaTimelineItem[];
  next: string | null;
  sources: Sources;
};
export type Runtime = 'Pi' | 'DPH' | 'Remote';
export type Computer = {
  deviceId: string;
  projectId: string;
  deviceName: string;
  projectName: string;
  online: boolean;
};
export type TaskSnapshot = {
  tasks: DelegatedTask[];
  runtimes?: Runtime[];
  attachmentRuntimes?: Runtime[];
  computers?: Computer[];
  runtimeAvailability?: { DPH?: { available: boolean } };
};
export type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  taskId?: string;
  state?: 'thinking' | 'delegated' | 'report' | 'unknown';
  attachments?: string[];
};
export type Approval = { id: string; taskId: string; revision: number; text: string };
export type PaProps = PersonalAgentPageProps & { settings: Settings; scope: string };
