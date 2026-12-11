import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  createAppEntryInbox,
  draftEntryFromNative,
  parseAppEntryUrl,
} from '../../shared/app-entry.mjs';
import type { AppEntry } from '../../shared/app-entry.mjs';
import { captureDelivery, type CaptureEntry } from '../../shared/capture-inbox.mjs';
import type { Page } from './types';

export type { AppEntry };
export const EXPLORE_PAGE = 'explore';
export type ShellPage = Page | typeof EXPLORE_PAGE;

type EntryEvents = {
  addListener(
    name: 'appEntry',
    callback: (event: { url?: string; draft?: unknown; deliveryId?: unknown }) => void,
  ): Promise<PluginListenerHandle>;
};
/** Why the system share sheet or the text-selection menu had nothing usable to bring in. */
export type EntryRejection = 'blank' | 'unsupported';
const nativeEntry = registerPlugin<EntryEvents>('AstralEntry');

export const appEntryInbox = createAppEntryInbox();

export function listenAppEntry(
  receive: (entry: AppEntry, capture?: CaptureEntry) => void,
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
      if (entry?.type === 'draft')
        receive(
          entry,
          captureDelivery(event.deliveryId, 'link', entry.text, entry.truncated) ?? undefined,
        );
      else if (entry) receive(entry);
      return;
    }
    const draft = draftEntryFromNative(event?.draft);
    if (!draft) return;
    if ('rejection' in draft) reject(draft.rejection);
    else {
      // The composer keeps its existing quotation and newline formatting. The
      // inbox receives the unmodified text supplied by the operating system.
      const native = event.draft as { text: string; overflow?: boolean };
      receive(
        draft.entry,
        captureDelivery(event.deliveryId, draft.entry.source, native.text, !!native.overflow) ??
          undefined,
      );
    }
  });
  return () => {
    active = false;
    void listener.then((handle) => handle.remove()).catch(() => {});
  };
}
