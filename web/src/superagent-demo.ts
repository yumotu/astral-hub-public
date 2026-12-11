import { useSyncExternalStore } from 'react';
import dataset from '../../demo/superagent/dataset.json' with { type: 'json' };
import { createPersonalDemoState, reducePersonalDemo } from '../../shared/superagent-demo.mjs';
export const superagentDemoData = dataset;
let state = createPersonalDemoState(dataset);
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function usePersonalDemo() {
  return useSyncExternalStore(subscribe, () => state);
}
export function demoAction(action: Record<string, unknown>) {
  state = reducePersonalDemo(state, action);
  for (const listener of listeners) listener();
  return state;
}
export function resetPersonalDemo() {
  state = createPersonalDemoState(dataset);
  for (const listener of listeners) listener();
}
