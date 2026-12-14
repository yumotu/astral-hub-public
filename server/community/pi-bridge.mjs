import { z } from 'zod';
import { createHash } from 'node:crypto';
import { fail } from '../accounts.mjs';
import { activityDeadline } from '../../deploy/pi/activity-deadline.mjs';
import { diagnosticSchema, toolsSchema } from './schemas.mjs';

export const keyFor = (owner, id) => createHash('sha256').update(`${owner}:${id}`).digest('hex');

export function createPiBridge({ projectLabels, pi, piReady, options }) {
  const principalFor = (actor) => ({
    id: actor.id,
    username: actor.username,
    admin: actor.role === 'owner',
  });
  async function projectsFor(actor) {
    const result = await bridge('/projects', undefined, 10000, principalFor(actor));
    return {
      projects: projectLabels.decorate(
        actor.id,
        'server',
        (result.projects || []).filter(
          (p) =>
            actor.role === 'owner' ||
            p.ownerId === actor.id ||
            ['read', 'edit'].includes(p.memberAccess),
        ),
      ),
    };
  }
  async function projectFor(actor, id, access = 'read') {
    const { projects } = await projectsFor(actor),
      project = projects.find((p) => p.id === id);
    if (!project) throw fail(actor.role === 'owner' ? 404 : 403, '此账号尚未获准访问这个项目。');
    if (
      access === 'edit' &&
      (project.readOnly ||
        (actor.role !== 'owner' && project.ownerId !== actor.id && project.memberAccess !== 'edit'))
    )
      throw fail(403, '此账号尚未获准修改这个项目。');
    return project;
  }
  const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const nativeAcknowledged = (path, result) => {
    if (!record(result) || Object.hasOwn(result, 'error') || result.type === 'error') return false;
    // A successful HTTP exchange alone does not confirm native work. Check the
    // endpoint's own result before settling its durable helper reservation.
    if (path === '/sessions/inspect')
      return (
        record(result.context) &&
        Number.isSafeInteger(result.context.messageCount) &&
        result.context.messageCount >= 0 &&
        Array.isArray(result.commands) &&
        result.commands.every((command) => record(command) && typeof command.name === 'string')
      );
    if (path === '/sessions/compact')
      return (
        result.type === 'done' &&
        record(result.compaction) &&
        typeof result.compaction.summary === 'string' &&
        Number.isFinite(result.compaction.tokensBefore) &&
        result.compaction.tokensBefore >= 0 &&
        (result.compaction.estimatedTokensAfter === undefined ||
          (Number.isFinite(result.compaction.estimatedTokensAfter) &&
            result.compaction.estimatedTokensAfter >= 0))
      );
    if (path === '/sessions/context')
      return (
        typeof result.model === 'string' &&
        result.model.length > 0 &&
        Number.isSafeInteger(result.contextWindow) &&
        result.contextWindow > 0
      );
    if (path === '/sessions/fork') return result.native === true;
    if (path === '/cancel' || path === '/sessions/delete') return result.ok === true;
    return true;
  };
  async function bridge(path, data, timeout = 10000, principal) {
    if (!piReady)
      throw Object.assign(fail(503, '远程 Pi 尚未配置。'), { nativeOutcome: 'rejected' });
    let response;
    try {
      response = await (pi.fetch ?? fetch)(`${pi.url}${path}`, {
        method: data ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${pi.token}`,
          ...(principal ? { 'X-Astral-Project-Principal': JSON.stringify(principal) } : {}),
          ...(data ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
    } catch {
      throw fail(502, 'Pi 连接超时或中断，请检查任务记录和项目文件。');
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw fail(502, 'Pi 返回了无效响应，请检查任务记录。');
    }
    if (!record(result)) throw fail(502, 'Pi 返回了无效响应，请检查任务记录。');
    for (const event of result.usageEvents || [])
      options.usage?.pi(
        data?.ownerId,
        { id: data?.requestId || data?.sessionKey, assistance: !!data?.mailAccess },
        event,
      );
    if (!response.ok)
      throw Object.assign(
        fail(
          [400, 403, 404, 409, 413, 429, 503].includes(response.status) ? response.status : 502,
          typeof result.error === 'string' ? result.error.slice(0, 500) : 'Pi 请求失败。',
        ),
        {
          // An acknowledged rejection differs from a dropped response or a
          // server-side failure whose native execution may still be pending.
          nativeOutcome: [400, 403, 404, 409, 413, 429].includes(response.status)
            ? 'rejected'
            : 'unknown',
          tools: toolsSchema.parse(result.tools || []),
          ...(result.diagnostic ? { diagnostic: diagnosticSchema.parse(result.diagnostic) } : {}),
        },
      );
    if (!nativeAcknowledged(path, result))
      throw Object.assign(fail(502, 'Pi 操作结果尚未确认，请检查任务记录。'), {
        nativeOutcome: 'unknown',
      });
    return result;
  }
  async function streamBridge(payload, res, onEvent) {
    let response;
    const controller = new AbortController();
    const deadline = activityDeadline(930000, () => controller.abort());
    try {
      response = await (pi.fetch ?? fetch)(`${pi.url}/run/stream`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${pi.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch {
      deadline.close();
      throw fail(502, 'Pi 连接中断。');
    }
    if (!response.ok) {
      deadline.close();
      let data = {};
      try {
        data = await response.json();
      } catch {}
      throw fail(response.status === 429 ? 429 : 502, data.error || 'Pi 请求失败。');
    }
    if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
      deadline.close();
      throw fail(502, 'Pi 服务需要升级才能流式输出。');
    }
    res?.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res?.flushHeaders();
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = '',
      result = null;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 1);
          if (!line) continue;
          if (Buffer.byteLength(line) > 4 * 1024 * 1024) throw fail(502, 'Pi 单条输出过多。');
          const e = JSON.parse(line);
          if (e.type !== 'ping') deadline.touch();
          if (e.type === 'extension_ui_request') deadline.wait(e.id);
          if (e.type === 'extension_ui_resolved') deadline.resume(e.id);
          if (['billing_start', 'billing_usage'].includes(e.type)) {
            options.usage?.pi(payload.ownerId, { id: payload.requestId || payload.sessionKey }, e);
            continue;
          }
          if (e.type === 'done') result = e;
          else if (e.type === 'error')
            throw Object.assign(
              fail(
                [400, 402, 429].includes(e.status) ? e.status : 502,
                z
                  .string()
                  .max(1000)
                  .parse(e.error || 'Pi 执行失败。'),
              ),
              {
                tools: toolsSchema.parse(e.tools || []),
                ...(e.diagnostic ? { diagnostic: diagnosticSchema.parse(e.diagnostic) } : {}),
              },
            );
          else if (e.type === 'runtime_warning') {
            const warning = {
              type: 'runtime_warning',
              diagnostic: diagnosticSchema.parse(e.diagnostic),
            };
            onEvent?.(warning);
            if (res && !res.destroyed) res.write(JSON.stringify(warning) + '\n');
          } else if (
            [
              'text_delta',
              'thinking_delta',
              'response_start',
              'usage',
              'tool_start',
              'tool_output',
              'tool_end',
              'compaction_start',
              'compaction_end',
              'ping',
              'steer_applied',
              'extension_ui_request',
              'extension_ui_resolved',
              'long_goal',
              'notification',
              'notification_policy',
            ].includes(e.type)
          ) {
            options.usage?.pi(
              payload.ownerId,
              { id: payload.requestId, assistance: !!payload.mailAccess },
              e,
            );
            onEvent?.(e);
            if (res && !res.destroyed) res.write(JSON.stringify(e) + '\n');
          }
        }
        if (Buffer.byteLength(buffer) > 4 * 1024 * 1024) throw fail(502, 'Pi 单条输出过多。');
      }
    } finally {
      deadline.close();
      reader.releaseLock();
    }
    if (buffer.trim() || !result) throw fail(502, 'Pi 流式结果不完整，请检查记录。');
    return result;
  }
  return { bridge, streamBridge, principalFor, projectsFor, projectFor };
}
