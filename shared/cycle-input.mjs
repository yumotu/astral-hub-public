import { z } from 'zod';
import { isBriefingTimezone } from './cycle-timing.mjs';

const uuid = z.string().uuid();
const targetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('server'),
      runtime: z.enum(['DPH','Pi']).default('DPH'),
      projectId: z.string().min(1).max(100).nullable().default(null),
    })
    .strict(),
  z
    .object({
      kind: z.literal('computer'),
      deviceId: uuid,
      projectId: uuid,
      access: z.enum(['read', 'edit']),
      execute: z.boolean(),
    })
    .strict()
    .refine((v) => !v.execute || v.access === 'edit', '执行命令需要文件修改权限。'),
]);
const fields = {
  name: z.string().trim().min(1).max(120),
  template: z.enum(['agenda', 'workspace', 'review', 'custom']),
  prompt: z.string().trim().min(1).max(4000),
  cadence: z.enum(['once', 'daily', 'weekly']),
  date: z.iso.date().nullable().default(null),
  weekday: z.number().int().min(1).max(7).default(1),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().max(100).refine(isBriefingTimezone, '请选择 IANA 时区。'),
  dstPolicy: z.literal('shift-forward-first').default('shift-forward-first'),
  target: targetSchema,
  goalId: uuid.nullable().default(null),
  conversationId: z.string().min(1).max(200).nullable().default(null),
  enabled: z.boolean(),
  historyCount: z.number().int().min(0).max(5).default(3),
};
const valid = (v) => v.cadence !== 'once' || v.date !== null;
export const cycleCreateSchema = z
  .object({ id: uuid, ...fields })
  .strict()
  .refine(valid, '一次性计划需要日期。');
export const cycleUpdateSchema = z
  .object({
    revision: z.number().int().positive(),
    ...Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [
        k,
        (v instanceof z.ZodDefault ? v.removeDefault() : v).optional(),
      ]),
    ),
  })
  .strict();
export const cycleRevisionSchema = z.object({ revision: z.number().int().positive() }).strict();
export const cycleRunSchema = z.object({ id: uuid }).strict();
