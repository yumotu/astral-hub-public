import { z } from 'zod';
export const notificationTargetSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('mail'),
      mailbox: z.string().trim().min(1).max(200),
      uid: z.number().int().positive().max(0xffffffff),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
      uidValidity: z.string().min(1).max(30),
    })
    .strict(),
  z.object({ type: z.literal('contact'), contactId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('contacts') }).strict(),
  z.object({ type: z.literal('superagent-briefing'), runId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('superagent-cycle'), runId: z.string().uuid() }).strict(),
]);

/** @typedef {import('zod').infer<typeof notificationTargetSchema>} NotificationTarget */

/** @param {NotificationTarget} target */
export function briefingFollowRequest(target) {
  if (target.type !== 'superagent-briefing' && target.type !== 'superagent-cycle') return undefined;
  return {
    tab: /** @type {const} */ ('briefings'),
    reportId: target.runId,
    legacyReport: target.type === 'superagent-briefing',
  };
}
