import { z } from 'zod';
import { notificationTargetSchema } from './notification-target.mjs';

export const appEntryScheme = 'astralhub';
export const appEntryUrlLimit = 4096;
const id = z.uuid().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const isId = (value) => id.safeParse(value).success;

export const appEntryPages = /** @type {const} */ ([
  'pi',
  'superagent',
  'workspace',
  'focus-radar',
  'mail',
  'social',
  'investment',
  'learning',
  'pet',
  'yushe',
  'tarot',
  'gallery',
  'history',
  'plugins',
]);
const page = z
  .object({ type: z.literal('page'), page: z.enum(appEntryPages), view: z.literal('legacy').optional() })
  .strict()
  .refine((entry) => entry.view === undefined || entry.page === 'superagent');
const conversation = z
  .object({ type: z.literal('conversation'), id, taskId: id.optional() })
  .strict();
export const appDraftSources = /** @type {const} */ (['share', 'selection', 'link']);
// The composer's own limit, so brought-in text behaves like typed or pasted text.
export const appDraftTextLimit = 8000;
// Brought-in text only fills a new conversation; the account still taps send.
const draft = z
  .object({
    type: z.literal('draft'),
    source: z.enum(appDraftSources),
    text: z
      .string()
      .min(1)
      .max(appDraftTextLimit)
      .refine((value) => value.trim()),
    truncated: z.boolean().default(false),
  })
  .strict();
// Entries arrive from other apps, notification taps and links, so nothing is accepted loosely.
export const appEntrySchema = z.discriminatedUnion('type', [
  page,
  conversation,
  draft,
  z.object({ type: z.literal('notification'), id }).strict(),
]);
export const appDestinationSchema = z.discriminatedUnion('type', [
  page,
  conversation,
  z
    .object({ type: z.literal('target'), target: notificationTargetSchema, noticeId: id })
    .strict(),
]);

/** @typedef {import('zod').infer<typeof appEntrySchema>} AppEntry */
/** @typedef {import('zod').infer<typeof appDestinationSchema>} AppDestination */

/** @param {unknown} value @returns {AppEntry|null} */
export function parseAppEntry(value) {
  const parsed = appEntrySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** @param {unknown} value @returns {AppEntry|null} */
export function parseAppEntryUrl(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > appEntryUrlLimit ||
    value !== value.trim() ||
    /[\x00-\x1f\x7f]|%(?![a-f0-9]{2})/i.test(value)
  ) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== `${appEntryScheme}:` ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.pathname !== ''
  )
    return null;
  const input = Object.assign(Object.create(null), { type: url.hostname.toLowerCase() });
  for (const key of url.searchParams.keys()) {
    if (Object.hasOwn(input, key)) return null;
    input[key] = url.searchParams.get(key);
  }
  // An address is itself a link, so it cannot present its text as shared or selected.
  if (input.type === 'draft') {
    if (input.source !== undefined && input.source !== 'link') return null;
    input.source = 'link';
  }
  return parseAppEntry(input);
}

/** @param {AppEntry} entry @returns {string} */
export function appEntryUrl(entry) {
  const parsed = parseAppEntry(entry);
  // An address is a link: it cannot stand for a share or a selection, nor tell a cut text apart.
  if (!parsed || (parsed.type === 'draft' && (parsed.truncated || parsed.source !== 'link')))
    return '';
  const query = new URLSearchParams(
    Object.entries(parsed).filter(
      ([key, value]) => key !== 'type' && key !== 'truncated' && value !== undefined,
    ),
  );
  const url = `${appEntryScheme}://${parsed.type}${query.size ? '?' + query : ''}`;
  return url.length <= appEntryUrlLimit ? url : '';
}

/** @param {unknown} search @returns {AppEntry|null} */
export function appEntryFromLaunchSearch(search) {
  if (typeof search !== 'string') return null;
  const params = new URLSearchParams(search);
  const notifications = params.getAll('notification');
  const conversations = params.getAll('piConversation');
  if (notifications.length > 1 || conversations.length > 1) return null;
  const [notification] = notifications;
  const [conversation] = conversations;
  if (notification !== undefined && !isId(notification)) return null;
  if (conversation !== undefined && !isId(conversation)) return null;
  if (notification) return { type: 'notification', id: notification };
  return conversation ? { type: 'conversation', id: conversation } : null;
}

/** @typedef {Extract<AppEntry, { type: 'draft' }>} AppDraftEntry */
// What the native side read from a share or text-selection intent.
const nativeDraft = z
  .object({
    source: z.enum(['share', 'selection']),
    text: z.string().optional(),
    // Set when the native side had to cut the text before handing it over.
    overflow: z.boolean().optional(),
    unsupported: z.literal(true).optional(),
  })
  .strict();
const quoteSelection = (text) =>
  text
    .split('\n')
    .map((line) => '> ' + line)
    .join('\n') + '\n\n';
// Cutting never leaves half of a character pair behind.
function cut(value, limit) {
  if (value.length <= limit) return { text: value, truncated: false };
  const last = value.charCodeAt(limit - 1);
  return {
    text: value.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit),
    truncated: true,
  };
}

/**
 * Turns a system share or a text-selection request into an entry that fills a new conversation.
 * @param {unknown} value
 * @returns {{ entry: AppDraftEntry } | { rejection: 'blank' | 'unsupported' } | null} null when malformed.
 */
export function draftEntryFromNative(value) {
  const parsed = nativeDraft.safeParse(value);
  if (!parsed.success) return null;
  const { source } = parsed.data;
  if (parsed.data.unsupported) return { rejection: 'unsupported' };
  const text = (parsed.data.text || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return { rejection: 'blank' };
  // Room for the question stays free below a quoted text.
  const quoted = source === 'selection';
  const fit = cut(quoted ? quoteSelection(text) : text, appDraftTextLimit - (quoted ? 2 : 0));
  return {
    entry: {
      type: 'draft',
      source,
      // A complete quotation already ends with the empty line; a cut one gets it back.
      text: fit.text + (quoted && fit.truncated ? '\n\n' : ''),
      truncated: fit.truncated || !!parsed.data.overflow,
    },
  };
}

const absent = (value) => value === null || value === undefined;
// Any malformed field rejects the whole entry instead of being dropped silently.
/** @param {any} value @returns {AppDestination|null} */
function contentDestination(value) {
  if (!value || typeof value !== 'object') return null;
  if (!absent(value.target)) {
    const target = notificationTargetSchema.safeParse(value.target);
    if (!target.success) return null;
    return {
      type: 'target',
      target: target.data,
      noticeId: isId(value.id) ? value.id : crypto.randomUUID(),
    };
  }
  if (absent(value.conversationId)) return null;
  if (!isId(value.conversationId) || (!absent(value.taskId) && !isId(value.taskId))) return null;
  return {
    type: 'conversation',
    id: value.conversationId,
    ...(isId(value.taskId) ? { taskId: value.taskId } : {}),
  };
}

/** @param {unknown} value @returns {AppEntry|AppDestination|null} */
export function destinationFromNotificationRef(value) {
  if (!value || typeof value !== 'object') return null;
  // A reference carrying an id is resolved by the server, which only returns the owner's notices.
  if (!absent(value.id)) return isId(value.id) ? { type: 'notification', id: value.id } : null;
  return contentDestination(value);
}

/** @param {unknown} value @returns {AppDestination} */
export function destinationFromNotification(value) {
  return contentDestination(value) || { type: 'page', page: 'pi' };
}

/**
 * Holds an entry that arrived before the account was signed in.
 * @returns {{ receive(entry: AppEntry|null, signedIn: boolean): AppEntry|null, take(): AppEntry|null, waiting(): AppEntry|null }}
 */
export function createAppEntryInbox() {
  let pending = null;
  return {
    // A newer entry always replaces the one waiting for sign-in.
    receive(entry, signedIn) {
      pending = null;
      if (!entry) return null;
      if (signedIn) return entry;
      if (entry.type === 'page' && entry.page !== 'superagent' && entry.page !== 'focus-radar')
        return entry;
      pending = entry;
      return null;
    },
    take() {
      const entry = pending;
      pending = null;
      return entry;
    },
    // Lets the sign-in page say what is waiting for the account.
    waiting: () => pending,
  };
}
