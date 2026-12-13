import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Undo2 } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { readChatPosition, restoreChatPosition, type ChatPosition } from './chat-reading-position';
import type { PaActivity } from './pa-agentcore';
import type { FindHit } from './pa-transcript';
import type { MaterialSearch } from './pa-materials';

type Pointer = Pick<PaActivity, 'id' | 'target'>;
type Place = { top: number; position: ChatPosition | null; atEnd: boolean };
type FileOrigin = Extract<MaterialSearch, { group: 'files' }>;
type Jump = Pointer & { hit?: FindHit; file?: FileOrigin };
type BackTarget = { label: string; open: () => void; file?: FileOrigin };

// A visit is one detour, even if the reader follows several links. Keep no
// previous transcript or search history when leaving this conversation.
export function usePaReading(
  scope: string,
  viewport: RefObject<HTMLDivElement | null>,
  pinned: { current: boolean },
  selectedTask?: string,
) {
  const [jump, setJump] = useState<Jump>();
  const [hit, setHit] = useState<FindHit>();
  const [place, setPlace] = useState<Place>();
  const [problem, setProblem] = useState('');
  const returnPending = useRef<Place | null>(null);
  const backTarget = useRef<BackTarget | undefined>(undefined);

  function forget() {
    setHit(undefined);
    setPlace(undefined);
    setProblem('');
    setJump(undefined);
    returnPending.current = null;
    backTarget.current = undefined;
  }
  useLayoutEffect(forget, [scope]);

  function locate(pointer: Pointer, match?: FindHit, origin?: BackTarget) {
    const box = viewport.current;
    if (!box) return;
    backTarget.current = origin;
    if (!place)
      setPlace({
        top: box.scrollTop,
        position: readChatPosition(box),
        atEnd: box.scrollHeight - box.scrollTop - box.clientHeight <= 2,
      });
    setProblem('');
    pinned.current = false;
    setHit(match);
    setJump({ id: pointer.id, target: pointer.target, hit: match, file: origin?.file });
  }
  function restore() {
    if (!place) return;
    returnPending.current = place;
    setHit(undefined);
    setPlace(undefined);
    setProblem('');
    const back = backTarget.current;
    backTarget.current = undefined;
    back?.open();
  }
  useBackLayer(!!place, restore, 72);
  useLayoutEffect(() => {
    const box = viewport.current;
    const previous = returnPending.current;
    if (!previous || !box) return;
    returnPending.current = null;
    box.focus({ preventScroll: true });
    box.scrollTop = previous.atEnd ? box.scrollHeight : previous.top;
    if (!previous.atEnd && previous.position) restoreChatPosition(box, previous.position);
    pinned.current = previous.atEnd;
  }, [place]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (!jump || !box) return;
    const target =
      jump.target === 'delegation'
        ? selectedTask === jump.id && box.querySelector<HTMLElement>('#pa-current-task')
        : box.querySelector<HTMLElement>(
            '[data-' + jump.target + '="' + CSS.escape(jump.id) + '"]',
          );
    setJump(undefined);
    if (!target) {
      setProblem('这条记录已更新，请重新查找。');
      return;
    }
    const source = jump.file;
    const role =
      source?.kind === 'upload' ? 'user' : source?.kind === 'reply' ? 'assistant' : 'supplement';
    const file =
      source &&
      target.querySelector<HTMLElement>(
        '[data-role="' +
          role +
          '"] [data-chat-file="' +
          CSS.escape(source.id) +
          '"] .chat-file-preview',
      );
    if (source && !file) setProblem('文件已变化，请回到文件重新选择。');
    (file || target).focus({ preventScroll: true });
    const line = jump.hit && target.querySelector('mark[data-pa-hit]');
    if (jump.hit && !line) setProblem('消息已变化，请重新查找。');
    const rect = (file || line || target).getBoundingClientRect();
    const offset = rect.height > box.clientHeight ? 12 : (box.clientHeight - rect.height) / 2;
    box.scrollTop += rect.top - box.getBoundingClientRect().top - offset;
  }, [jump, selectedTask]);

  function highlight(id: string, role: FindHit['role'], text: string) {
    if (!hit || id !== hit.id || role !== hit.role || text?.slice(hit.start, hit.end) !== hit.match)
      return text;
    return (
      <>
        {text.slice(0, hit.start)}
        <mark data-pa-hit="" data-short={hit.match.length <= 10 ? '' : undefined}>
          {hit.match}
        </mark>
        {text.slice(hit.end)}
      </>
    );
  }

  const back = place && (
    <div className="pa-reading-back">
      {problem && <span role="status">{problem}</span>}
      <button type="button" onClick={restore}>
        <Undo2 size={16} strokeWidth={1.75} aria-hidden />
        {backTarget.current?.label ?? '回到刚才'}
      </button>
    </div>
  );
  return { locate, back, forget, restore, visiting: !!place, highlight };
}
