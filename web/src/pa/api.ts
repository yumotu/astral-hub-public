import { useLayoutEffect, useRef } from 'react';
import { api } from '../data';
import type { Settings } from '../types';
import type { Request } from './types';

export const statusCode = (error: unknown) => (error as { status?: number })?.status ?? 0;
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : '请求暂不可用。';

export function useScope(settings: Settings) {
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const current = new AbortController();
    controller.current = current;
    const reset = () => current.abort();
    window.addEventListener('astral:account-reset', reset);
    return () => {
      reset();
      window.removeEventListener('astral:account-reset', reset);
    };
  }, []);
  const live = () => controller.current?.signal.aborted === false;
  const request: Request = async <T>(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) => {
    const account = controller.current?.signal;
    if (!settings.sessionToken || !account || account.aborted)
      throw new DOMException('登录已切换。', 'AbortError');
    const combined = signal ? AbortSignal.any([signal, account]) : account;
    const result = await api<T>(settings, path, body, method, false, {
      fresh: true,
      signal: combined,
    });
    combined.throwIfAborted();
    return result;
  };
  return { request, live, scopeSignal: controller };
}

export type Scope = ReturnType<typeof useScope>;
