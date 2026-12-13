import { useEffect, useState, type ComponentProps } from 'react';
import { lazyPage } from './lazy-page';
import { Capacitor } from '@capacitor/core';
import { Menu } from 'lucide-react';
import { CaptureInboxButton } from '../CaptureInbox';
import { serverIdentity } from '../session';

let loaded = false;
const PiPage = lazyPage(async () => {
  const { PiPage } = await import('../PiPage');
  loaded = true;
  return { default: PiPage };
});

// React.lazy caches a rejected import. A cold web tab must not request the
// assistant chunk while offline. Bundled clients can read their local assets.
function needsConnection() {
  const bundled = window.astralDesktop || location.protocol === 'capacitor:' ||
    (Capacitor.isNativePlatform() && location.hostname === 'localhost');
  return !loaded && !bundled && !navigator.onLine;
}

export function AssistantEntry(props: ComponentProps<typeof PiPage>) {
  const [waiting, setWaiting] = useState(needsConnection);
  useEffect(() => {
    if (!waiting) return;
    const resume = () => setWaiting(needsConnection());
    window.addEventListener('online', resume);
    resume();
    return () => window.removeEventListener('online', resume);
  }, [waiting]);
  if (!waiting) return <PiPage {...props} />;
  const draft = props.session && props.prefill?.owner === props.session.user.id &&
    props.prefill.server === serverIdentity(props.settings) ? props.prefill : null;
  return (
    <section className="capture-offline" aria-label="准备中的对话消息">
      <header>
        <button type="button" className="mobile-menu icon-btn" aria-label="打开导航" onClick={props.openNavigation}>
          <Menu size={20} aria-hidden="true" />
        </button>
        <h2>助手</h2>
        <CaptureInboxButton />
      </header>
      <p role="status">当前离线，联网后会自动打开助手。</p>
      {draft && (
        <>
          <p>内容尚未发送。可以先打开「待整理」保存到本机。</p>
          <p className="capture-inbox-text">{draft.text}</p>
          {draft.truncated && <small>内容较长，此处仅预览带入对话的部分。</small>}
        </>
      )}
    </section>
  );
}
