import type { DelegatedTask } from './SuperAgentCaretaker';
import { computerAuthorizationActive, parseComputerAuthorization } from '../../shared/computer-authorization.mjs';

type Decision = { id: string; taskId: string; revision: number; text: string };

// A device claiming a queued job advances the ledger revision. Only a revoke
// may follow that transition, once, for the exact same active grant. Reuse the
// decision ID so an earlier accepted decision cannot be applied twice.
export async function submitComputerDecision(
  target: DelegatedTask,
  input: Decision,
  post: (decision: Decision) => Promise<{ task: DelegatedTask }>,
  read: () => Promise<{ tasks: DelegatedTask[] }>,
) {
  try {
    return await post(input);
  } catch (error) {
    if ((error as { status?: number })?.status !== 409 ||
        parseComputerAuthorization(input.text)?.action !== 'revoke' ||
        target.id !== input.taskId || !computerAuthorizationActive(target)) throw error;
    const { tasks } = await read();
    const current = tasks.find(item => item.id === target.id);
    if (!current?.revision || current.revision <= input.revision ||
        current.deviceId !== target.deviceId || current.projectId !== target.projectId ||
        current.authorization?.grantId !== target.authorization?.grantId ||
        current.authorization?.backgroundPlanId !== target.authorization?.backgroundPlanId ||
        !computerAuthorizationActive(current)) throw error;
    return post({ ...input, revision: current.revision });
  }
}
