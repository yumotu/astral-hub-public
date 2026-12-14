import { Suspense, createElement as h, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { usePaSwipe } from '../pa-swipe';
import { useBackLayer } from '../back-navigation';
import { DialogHost } from '../dialog-host';
import { fallback } from './ui';

export function PaDialog({
  title,
  children,
  onClose,
  priority = 105,
  sheet = false,
  resources = false,
  backStep,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  priority?: number;
  sheet?: boolean;
  resources?: boolean;
  backStep?: React.RefObject<null | (() => void)>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  function dismiss() {
    ref.current?.close();
    onClose();
  }
  const back = () => (backStep?.current ? backStep.current() : dismiss());
  useBackLayer(true, back, priority);
  const swipe = usePaSwipe(resources, true, back);
  return h(
    'dialog',
    {
      ref,
      ...swipe,
      role: 'dialog',
      className: resources
        ? 'pa-source pa-panel pa-sheet pa-resources-panel'
        : sheet
          ? 'pa-source pa-panel pa-sheet'
          : 'pa-source pa-panel',
      'aria-label': title,
      onCancel: (event: React.SyntheticEvent) => {
        event.preventDefault();
        back();
      },
    },
    h(
      'header',
      { className: 'pa-source-header' },
      h('h2', null, title),
      h(
        'button',
        {
          className: 'pa-source-close',
          type: 'button',
          'aria-label': '关闭详情',
          onClick: dismiss,
        },
        h(X, { size: 18, 'aria-hidden': true }),
      ),
    ),
    h(DialogHost.Provider, { value: ref }, h(Suspense, { fallback: fallback() }, children)),
  );
}
