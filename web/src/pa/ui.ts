import { createElement as h, type ReactNode } from 'react';
import { PaMessage } from '../PaMessage';
import { kinds } from './projection';
import type { Source, Sources } from './types';

export const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
export const timeOf = (value: string) => timeFormat.format(new Date(value));
export const fallback = () => h('p', { role: 'status' }, '正在打开…');
export const button = (label: string, onClick: () => void, extra: Record<string, unknown> = {}) =>
  h('button', { type: 'button', onClick, ...extra }, label);
export const actions = (...children: ReactNode[]) =>
  h('div', { className: 'pa-ideas' }, ...children);
export const notice = (text: string, child?: ReactNode) =>
  h('div', { className: 'pa-notice', role: 'status' }, text, child);

export const message = (role: 'user' | 'assistant', text: ReactNode, ...children: ReactNode[]) =>
  h(PaMessage, { role, text }, ...children);

export function SourcesNotice({ sources }: { sources?: Sources }) {
  const missing = Object.entries(sources ?? {}).filter(([, state]) => state === 'unavailable');
  return missing.length
    ? notice('暂不可用：' + missing.map(([key]) => kinds[key as Source]).join('、'))
    : null;
}
