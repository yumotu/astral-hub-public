import { fail } from './accounts.mjs';

export const piWorkRetired =
  '普通助手的 Pi 会话已停用执行。请保留旧记录，在助手中关联 DPH 工作区后新建或手动继续。';

export function rejectPiWork() {
  throw fail(410, piWorkRetired);
}
