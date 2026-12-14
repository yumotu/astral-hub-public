import { useEffect, useRef, useState } from 'react';
import { deliveryState, turnState, type conversationState } from '../pa-agentcore';
import { taskPending, type PiTask } from '../pi-tasks';
import type { PaVisualState } from '../PaParticles';
import type { DelegatedTask } from '../SuperAgentCaretaker';
import type { Home, Mode, Request, View } from './types';
import type { Planning } from '../pa-planning';

function useTextPulse(key: string, text: string, running: boolean) {
  const previous = useRef({ key, text });
  const [pulse, setPulse] = useState<string | null>(null);
  useEffect(() => {
    const changed = previous.current.key === key && previous.current.text !== text;
    previous.current = { key, text };
    if (!running || !changed || !text || document.hidden) {
      setPulse(null);
      return;
    }
    setPulse(key);
    const timer = window.setTimeout(() => setPulse(null), 700);
    return () => window.clearTimeout(timer);
  }, [key, text, running]);
  return running && pulse === key;
}

export function useAssistantActivity({
  mode,
  view,
  task,
  piTasks,
  conversation,
  voice,
  busy,
  engine,
  request,
  home,
}: {
  mode: Mode;
  view: View;
  task?: DelegatedTask;
  piTasks: PiTask[];
  conversation: ReturnType<typeof conversationState>;
  voice: string;
  busy: string;
  engine: Planning;
  request: Request;
  home: Home | null;
}) {
  const { currentTurn, sendingRows, blocked } = conversation;
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const [proactive, setProactive] = useState(false);
  const priorCards = useRef(new Set<string>());
  const piDelegation =
    task?.runtime === 'Pi'
      ? piTasks.find(
          (turn) => turn.conversationId === (task.conversationId ?? task.id) && taskPending(turn),
        )
      : undefined;
  const currentText =
    mode === 'conversation'
      ? currentTurn?.output || ''
      : piDelegation?.output || (reply?.id === task?.id ? reply?.text || '' : '');
  const isRunning =
    mode === 'conversation'
      ? !!currentTurn && turnState(currentTurn).phase === 'working'
      : task?.status === 'running' || task?.status === 'queued';
  const textAdvancing = useTextPulse(
    (mode === 'conversation' ? currentTurn?.id : task?.id) ?? '',
    currentText,
    isRunning,
  );
  const queued =
    mode === 'conversation' &&
    sendingRows.some((row) => deliveryState(row, blocked).phase === 'working');
  const visual: PaVisualState =
    voice === 'listening'
      ? 'listening'
      : textAdvancing
        ? 'speaking'
        : isRunning || queued || busy === '发送' || engine.run?.status === 'running'
          ? 'thinking'
          : proactive
            ? 'proactive'
            : 'idle';

  // Surface live DPH text only for the selected, actively running delegation.
  useEffect(() => {
    if (
      mode !== 'delegate' ||
      view !== 'home' ||
      !task ||
      task.status !== 'running' ||
      (task.runtime !== 'DPH' && task.origin !== 'dph')
    )
      return;
    const controller = new AbortController();
    let reading = false;
    const load = async () => {
      if (document.hidden || reading || controller.signal.aborted) return;
      reading = true;
      try {
        const result = await request<{
          execution: { messages?: { role: string; text: string }[] };
        }>(
          '/superagent/dph/tasks/' + encodeURIComponent(task.id),
          undefined,
          'GET',
          controller.signal,
        );
        if (!controller.signal.aborted) {
          const text =
            result.execution?.messages?.filter((message) => message.role === 'assistant').at(-1)
              ?.text || '';
          setReply({ id: task.id, text });
        }
      } catch {
        // The task snapshot remains the status authority if live execution is unavailable.
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [mode, view, task?.id, task?.status]);

  useEffect(() => {
    if (view !== 'home' || !home || document.hidden) return;
    const seen = priorCards.current;
    const revisions = home.cards.map((item) =>
      JSON.stringify([
        item.sourceRef.type,
        item.sourceRef.id,
        item.kind,
        item.occurredAt,
        item.title,
        item.reason,
      ]),
    );
    const fresh = revisions.some((key) => !seen.has(key));
    for (const key of revisions) seen.add(key);
    if (visual !== 'idle' || !fresh) return;
    setProactive(true);
    const end = window.setTimeout(() => setProactive(false), 600);
    return () => {
      window.clearTimeout(end);
      setProactive(false);
    };
  }, [view, home]);
  return { isRunning, visual, reply, piDelegation };
}
