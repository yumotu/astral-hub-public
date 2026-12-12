import { z } from 'zod';
import { isBriefingTimezone } from './briefing-timing.mjs';

const timezoneSchema = z.string().trim().min(1).max(100).refine(isBriefingTimezone, '请选择有效的 IANA 时区。');

export const personalBriefingScheduleSchema = z.object({
  revision: z.number().int().nonnegative(),
  cadence: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(1).max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: timezoneSchema,
  enabled: z.boolean(),
}).strict();
export const personalBriefingRunSchema = z.object({ id: z.string().uuid() }).strict();
