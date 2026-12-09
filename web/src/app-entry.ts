import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  createAppEntryInbox,
  draftEntryFromNative,
  parseAppEntryUrl,
} from '../../shared/app-entry.mjs';
import type { AppEntry } from '../../shared/app-entry.mjs';

export type { AppEntry };

type EntryEvents = {
  addListener(
    name: 'appEntry',
    callback: (event: { url?: string; draft?: unknown }) => void,
  ): Promise<PluginListenerHandle>;
};
/** Why the system share sheet or the text-selection menu had nothing usable to bring in. */
export type EntryRejection = 'blank' | 'unsupported';
const nativeEntry = registerPlugin<EntryEvents>('AstralEntry');

export const appEntryInbox = createAppEntryInbox();

export function listenAppEntry(
  receive: (entry: AppEntry) => void,
  events: () => EntryEvents | null = () =>
    Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' ? nativeEntry : null,
  reject: (reason: EntryRejection) => void = () => {},
): () => void {
  const source = events();
  if (!source) return () => {};
  let active = true;
  const listener = source.addListener('appEntry', (event) => {
    if (!active) return;
    // An address comes from a link; a share or a selection arrives as read by the native side.
    if (event?.url !== undefined) {
      const entry = parseAppEntryUrl(event.url);
      if (entry) receive(entry);
      return;
    }
    const draft = draftEntryFromNative(event?.draft);
    if (!draft) return;
    if ('rejection' in draft) reject(draft.rejection);
    else receive(draft.entry);
  });
  return () => {
    active = false;
    void listener
      .then((handle) => handle.remove())
      .catch(() => {});
  };
}
