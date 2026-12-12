import { createElement, lazy as reactLazy, useState, useSyncExternalStore, type ComponentProps, type ComponentType } from 'react';

function connectivityChanged(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

function Unavailable({ retry }: { retry: () => void }) {
  const online = useSyncExternalStore(connectivityChanged, () => navigator.onLine);
  return (
    <section className="page-kit" role="alert">
      <p>{online ? '此页暂未加载成功。请检查网络后重试。' : '已离线，联网后可重试。'}</p>
      <button type="button" className="secondary" disabled={!online} onClick={retry}>
        重新加载此页
      </button>
    </section>
  );
}

// Vite records a stylesheet as seen before its request completes. Retrying
// the import alone would open the view without the styles lost in transit.
function restore(failed: HTMLLinkElement, missing: Set<HTMLLinkElement>) {
  missing.delete(failed);
  if (!failed.isConnected) return;
  return new Promise<void>(resolve => {
    const link = failed.cloneNode(false) as HTMLLinkElement;
    link.onload = () => resolve();
    link.onerror = () => {
      missing.add(link);
      resolve();
    };
    failed.replaceWith(link);
  });
}

// Keep React's lazy cache per page. Only import failures get a local retry;
// a render or API error is never silently turned into a network retry.
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  type P = ComponentProps<T>;
  const missing = new Set<HTMLLinkElement>();
  type Props = { original: P; retry: () => void };
  function attempt() {
    return reactLazy<ComponentType<Props>>(async () => {
      try {
        if (missing.size) {
          await Promise.all([...missing].map(link => restore(link, missing)));
          if (missing.size) return { default: Unavailable };
        }
        const head = document.head;
        const before = head.childElementCount;
        const module = load();
        // Record only links added synchronously by this page's preload.
        for (const link of Array.from(head.children).slice(before)) {
          // Chromium can expose an empty CSSStyleSheet even for a failed request.
          if (link instanceof HTMLLinkElement && link.rel === 'stylesheet')
            link.addEventListener('error', () => missing.add(link), { once: true });
        }
        const { default: Page } = await module;
        return { default: ({ original }: Props) => createElement(Page, original) };
      } catch {
        return { default: Unavailable };
      }
    });
  }
  let cached = attempt();
  return function LazyPage(props: P) {
    const [View, setView] = useState(() => cached);
    return <View original={props} retry={() => {
      if (cached === View) cached = attempt();
      setView(() => cached);
    }} />;
  };
}
