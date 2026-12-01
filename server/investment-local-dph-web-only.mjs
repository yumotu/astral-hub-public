// Loaded by the native DeepSeek Harness Agent preset, in its own scope.
export const name = 'astral-investment-web-only';
export const inject = ['tools'];

export function apply(ctx) {
  const permitted = new Set(['web_search', 'web_fetch']);
  const denied = ctx.tools.definitions()
    .map(({ name }) => name)
    .filter((name) => name !== 'run_code' && !permitted.has(name));
  if (denied.length) ctx.effect(() => ctx.tools.restrict({ deny: denied }));
  ctx.effect(() => ctx.tools.guard(({ name }) =>
    permitted.has(name) ? undefined : '投资资料查证只允许查询和读取公开网页。'
  ));
}
