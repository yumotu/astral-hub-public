import type { ChatPosition } from './chat-reading-position';
import type { conversationState } from './pa-agentcore';

type Entry = ReturnType<typeof conversationState>['turns'][number];
type Frontier = { last: string; unfinished: string[] };
export type ReadingMark = { position: ChatPosition; frontier: Frontier };
export type ReadingMarks = Map<string, ReadingMark>;

// Retain only a pointer and the message IDs needed to recognise new answers.
// Prepending an old page, streaming more tokens or opening a result is not a new answer.
export function readFrontier(entries: readonly Entry[]): Frontier {
  return {
    last: entries.at(-1)?.turn.id ?? '',
    unfinished: entries
      .filter(({ task }) => task && ['running', 'stopping'].includes(task.status))
      .slice(-50)
      .map(({ turn }) => turn.id),
  };
}

export function repliesSince(frontier: Frontier, entries: readonly Entry[]) {
  const at = entries.findIndex(({ turn }) => turn.id === frontier.last);
  const waiting = new Set(frontier.unfinished);
  return entries.filter(
    ({ turn, task }, index) =>
      (waiting.has(turn.id) || (at >= 0 && index > at)) &&
      (!task || task.status === 'done') &&
      (!!turn.output?.trim() || !!turn.artifacts?.length),
  ).length;
}

// One map per signed-in workspace. Limit idle conversations and never store text.
export function rememberReading(
  marks: ReadingMarks,
  key: string,
  position: ChatPosition,
  entries: readonly Entry[],
) {
  const frontier = marks.get(key)?.frontier ?? readFrontier(entries);
  marks.delete(key);
  marks.set(key, { position, frontier });
  if (marks.size > 24) marks.delete(marks.keys().next().value!);
}
