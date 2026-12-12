import { z } from 'zod';

const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const uuid = z.uuid().transform((value) => value.toLowerCase());
const required = (max) => z.string().trim().min(1).max(max);
const capturedText = (max) => z.string().max(max).refine(
  (value) => value.isWellFormed() && value.trim().length > 0,
  { message: '捕获须包含有效文字。' },
);
const note = z.string().trim().max(600);
const version = z.string().trim().max(128);
const revision = z.number().int().nonnegative();

const evidence = z.object({
  label: required(160),
  reference: required(600),
  version,
  commit: version,
}).strict();

const stage = z.object({
  id: uuid,
  title: required(160),
  status: z.enum(['pending', 'running', 'blocked', 'pending_review', 'done']),
  blocker: note,
  nextStep: note,
  evidence: z.array(evidence).max(6),
}).strict();

export const projectProgressCreate = z.object({ name: required(160), requestId: uuid.optional() }).strict();
export const projectProgressUpdate = z.object({
  revision,
  version,
  commit: version,
  nextStep: note,
  stages: z.array(stage).max(24),
}).strict().refine(
  ({ stages }) => new Set(stages.map(({ id }) => id)).size === stages.length,
  { message: '项目阶段不能重复。', path: ['stages'] },
);
export const projectProgressConfirm = z.object({ revision, stageId: uuid }).strict();
export const projectProgressId = identifier;
export const projectCaptureCursor = uuid;
export const projectCaptureCreate = z.object({
  projectId: identifier,
  captureId: uuid,
  title: capturedText(160),
  text: capturedText(4000),
}).strict();
