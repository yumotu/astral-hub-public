import { useEffect, useRef, useState } from 'react';
import type { DelegatedTask } from '../SuperAgentCaretaker';
import { messageOf } from './api';
import type { Message, Request, TaskSnapshot } from './types';

export const active = (task: DelegatedTask) =>
  ['queued', 'running', 'waiting_user'].includes(task.status);

function readMessages(key: string): Message[] {
  try {
    const result = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(result)
      ? result
          .filter(
            (item) =>
              item &&
              typeof item.id === 'string' &&
              typeof item.text === 'string' &&
              typeof item.createdAt === 'string' &&
              ['user', 'assistant'].includes(item.role),
          )
          .slice(-60)
      : [];
  } catch {
    return [];
  }
}

function mergeMessages(previous: Message[], entries: Message[]) {
  const items = new Map(previous.map((item) => [item.id, item]));
  for (const item of entries) items.set(item.id, item);
  return [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-60);
}

function reportFor(task: DelegatedTask): Message[] {
  const text =
    task.status === 'waiting_user' ? task.attention || task.report : task.report || task.attention;
  if (!text) return [];
  return [
    {
      id: `task-report-${task.id}:${task.revision ?? 0}`,
      role: 'assistant',
      taskId: task.id,
      state: 'report',
      text,
      createdAt: task.updatedAt || task.createdAt || new Date().toISOString(),
    },
  ];
}

function mergeTask(current: DelegatedTask | undefined, next: DelegatedTask) {
  if (!current) return next;
  if ((current.revision ?? 0) > (next.revision ?? 0)) return current;
  if (!active(current) && active(next) && current.revision === next.revision) return current;
  return next;
}

export function useDelegation(
  scope: string,
  request: Request,
  live: () => boolean,
  enabled: boolean,
) {
  const key = 'astral.superagent.chat:' + scope;
  const [messages, setMessages] = useState(() => readMessages(key));
  const [snapshot, setSnapshot] = useState<TaskSnapshot | null>(null);
  const [error, setError] = useState('');
  const [latestId, selectTask] = useState('');
  const [refresh, setRefresh] = useState(0);
  const tasksRef = useRef<DelegatedTask[]>([]);
  const reportKeys = useRef(
    new Set(messages.filter((item) => item.state === 'report').map((item) => item.id)),
  );
  const reportObserved = useRef(false);
  const tasks = snapshot?.tasks ?? [];

  function append(entries: Message[]) {
    if (!entries.length || !live()) return;
    const next = mergeMessages(readMessages(key), entries);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setMessages(next);
    } catch {
      setMessages((previous) => mergeMessages(previous, entries));
    }
  }

  function publish(next: DelegatedTask[]) {
    const reports = next.flatMap(reportFor).filter((item) => {
      if (reportKeys.current.has(item.id)) return false;
      reportKeys.current.add(item.id);
      return true;
    });
    append(reports);
    if (reports.length && reportObserved.current)
      window.dispatchEvent(new Event('astral:task-report'));
    reportObserved.current = true;
  }

  function receive(task: DelegatedTask) {
    const current = tasksRef.current;
    const accepted = mergeTask(
      current.find((item) => item.id === task.id),
      task,
    );
    const next = [accepted, ...current.filter((item) => item.id !== task.id)];
    tasksRef.current = next;
    setSnapshot((old) => ({ ...old, tasks: next }));
    publish([accepted]);
    selectTask(accepted.id);
    setRefresh((value) => value + 1);
  }

  useEffect(() => {
    if (!enabled) return;
    let pending: AbortController | null = null;
    const load = async () => {
      if (document.hidden || pending || !live()) return;
      const controller = new AbortController();
      pending = controller;
      const start = tasksRef.current;
      try {
        const result = await request<TaskSnapshot>(
          '/superagent/tasks',
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        const known = new Map(tasksRef.current.map((task) => [task.id, task]));
        const received = result.tasks.map((task) => mergeTask(known.get(task.id), task));
        const present = new Set(received.map((task) => task.id));
        // Retain a receipt accepted while this read was already in flight.
        const previous = new Set(start);
        const newer = tasksRef.current.filter(
          (task) => !present.has(task.id) && !previous.has(task),
        );
        const next = [...newer, ...received];
        tasksRef.current = next;
        setSnapshot({ ...result, tasks: next });
        setError('');
        publish(next);
      } catch (error) {
        if (!controller.signal.aborted && live()) setError(messageOf(error));
      } finally {
        if (pending === controller) pending = null;
      }
    };
    const visibility = () => {
      if (document.hidden) {
        pending?.abort();
        pending = null;
      } else void load();
    };
    void load();
    const timer = window.setInterval(load, 3500);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [enabled, refresh]);

  const recorded = [...messages].reverse().find((message) => message.taskId)?.taskId;
  return {
    messages,
    append,
    tasks,
    snapshot,
    error,
    receive,
    selectTask,
    selectedId: latestId,
    current: tasks.find((task) => task.id === (latestId || recorded)),
    refresh: () => setRefresh((value) => value + 1),
  };
}

export type Delegation = ReturnType<typeof useDelegation>;
