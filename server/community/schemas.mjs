import { z } from 'zod';

export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{2,31}$/, '用户名为 3–32 位小写字母、数字、下划线或短横线');
export const password = z.string().min(10, '密码至少 10 个字符').max(128);
export const displayName = z.string().trim().min(1).max(40);
export const uuid = z.string().uuid();
export const diagnosticSchema = z
  .object({
    code: z.string().regex(/^[a-z_]{1,64}$/),
    message: z.string().max(500),
    details: z.string().max(12000),
    phase: z.enum(['startup', 'run']),
    exitCode: z.number().int().optional(),
  })
  .strict();
export const projectIdSchema = z.string().regex(/^[a-z0-9-]{1,50}$/);
export const toolsSchema = z
  .array(
    z
      .object({
        id: z.string().max(200),
        name: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
        path: z.string().max(500),
        command: z.string().max(8000).optional(),
        arguments: z.string().max(12000).optional(),
        output: z.string().max(12000).optional(),
        exitCode: z.number().int().optional(),
        projectId: projectIdSchema.optional(),
        status: z.enum(['done', 'error', 'running']),
        summary: z.string().max(1000).optional(),
        backupId: z.string().uuid().optional(),
        sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        bytes: z.number().int().nonnegative().optional(),
        added: z.number().int().nonnegative().optional(),
        removed: z.number().int().nonnegative().optional(),
        todoAction: z.string().max(30).optional(),
        todos: z
          .array(
            z
              .object({
                id: z.string().max(160),
                text: z.string().max(2000),
                status: z.enum(['pending', 'running', 'done', 'cancelled']),
              })
              .strict(),
          )
          .max(100)
          .optional(),
      })
      .strict(),
  )
  .max(100);
export const messageSchema = z
  .object({
    id: uuid,
    conversationId: uuid,
    input: z.string().trim().min(1).max(8000),
    projectId: projectIdSchema.nullable().default(null),
    access: z.enum(['read', 'edit']).default('read'),
    thinkingLevel: z.enum(['off', 'low', 'high', 'max']).default('off'),
    attachments: z.array(uuid).max(8).default([]),
    mode: z.enum(['queue', 'steer']).default('queue'),
    parentId: uuid.nullable().default(null),
  })
  .strict();
