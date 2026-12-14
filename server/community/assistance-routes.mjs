export async function assistanceRoutes({ path, method, req, json, actor }, { body, cleanupHelper, selectionSession, lifetimePreferences, lifetimeStatus, assist, helperLifetime, helperParent }) {
  if (path === '/api/pi/assist/cleanup' && method === 'POST') {
    json(200, await cleanupHelper(actor.id, await body(req)));
    return true;
  }
  if (path === '/api/pi/assist/session' && method === 'POST') {
    json(200, await selectionSession(actor.id, await body(req)));
    return true;
  }
  if (path === '/api/pi/assist/preferences' && method === 'PATCH') {
    json(200, await lifetimePreferences(actor.id, await body(req)));
    return true;
  }
  if (path === '/api/pi/assist/preferences' && method === 'POST') {
    json(200, await lifetimeStatus(actor.id, await body(req)));
    return true;
  }
  if (path === '/api/pi/assist' && method === 'POST') {
    const task = await assist(actor.id, await body(req));
    json(202, {
      task,
      ...(task.assistance === 'selection'
        ? helperLifetime(
            actor.id,
            task.conversationId,
            helperParent(actor.id, task.conversationId),
          )
        : {}),
    });
    return true;
  }
  return false;
}
