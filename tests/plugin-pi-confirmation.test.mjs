import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once, EventEmitter } from 'node:events';
import test from 'node:test';
import appTools from '../deploy/pi/app-tools.mjs';
import { pluginApp } from './fixtures/plugin-app.mjs';
import {
  confirmationFiles,
  confirmationFunction,
  exercisePluginDecision,
  pluginReceipts,
} from './fixtures/plugin-confirmation.mjs';

test(
  'Pi app_functions waits for the plugin decision and commits only once',
  { timeout: 30_000 },
  async (t) => {
    const bridge = new EventEmitter();
    let finishTask;
    const f = await pluginApp(t, {
      generateTitle: async () => '插件确认验收',
      piConfig: {
        url: 'http://test-pi',
        token: 'test-pi-token',
        async fetch(url, options) {
          if (url.endsWith('/health')) return Response.json({ ready: true, nativeSessions: false });
          if (url.endsWith('/projects')) return Response.json({ projects: [] });
          const task = JSON.parse(options.body);
          return new Promise((resolve) => {
            finishTask = () => resolve(Response.json({ output: '插件确认验收结束' }));
            bridge.emit(task.requestId, task.appAccess);
          });
        },
      },
    });
    t.after(() => finishTask?.());
    const upload = await f.upload(confirmationFiles);
    assert.equal(upload.status, 200);
    const imported = await f.confirm(upload.body.importId);
    assert.equal(imported.status, 200);
    assert.equal(imported.body.package.enabled, true);

    for (const [decision, text] of [
      ['deny', '拒绝后的请求'],
      ['confirm', '确认后的请求'],
    ]) {
      const taskId = randomUUID();
      const signal = AbortSignal.timeout(10_000);
      const scopeReady = once(bridge, taskId, { signal });
      scopeReady.catch(() => {});
      const accepted = await f.request(
        '/pi/tasks',
        {
          id: taskId,
          conversationId: randomUUID(),
          input: text,
        },
        f.owner.token,
      );
      assert.equal(accepted.status, 202);
      const [scope] = await scopeReady;
      assert.ok(scope?.token);

      let tool;
      const previous = process.env.ASTRAL_APP_ACCESS_URL;
      const previousToken = process.env.ASTRAL_APP_ACCESS_TOKEN;
      try {
        process.env.ASTRAL_APP_ACCESS_URL = f.base() + '/api/pi/app-access';
        process.env.ASTRAL_APP_ACCESS_TOKEN = scope.token;
        appTools({
          on() {},
          registerTool(definition) {
            tool = definition;
          },
        });
      } finally {
        if (previous === undefined) delete process.env.ASTRAL_APP_ACCESS_URL;
        else process.env.ASTRAL_APP_ACCESS_URL = previous;
        if (previousToken === undefined) delete process.env.ASTRAL_APP_ACCESS_TOKEN;
        else process.env.ASTRAL_APP_ACCESS_TOKEN = previousToken;
      }

      try {
        const catalog = await tool.execute('catalog', { action: 'catalog' }, signal);
        const { functions } = JSON.parse(catalog.content[0].text);
        assert.equal(
          functions.find((entry) => entry.name === confirmationFunction)?.confirmation,
          true,
        );
        const result = tool.execute(
          `invoke-${decision}`,
          {
            action: 'invoke',
            name: confirmationFunction,
            input: { text },
          },
          signal,
        );
        const [outcome, proposal] = await Promise.all([
          result,
          exercisePluginDecision({
            request: f.request,
            db: f.store.db,
            owner: f.owner,
            member: f.member,
            taskId,
            text,
            decision,
            signal,
          }),
        ]);
        const value = JSON.parse(outcome.content[0].text);
        assert.equal(value.id, proposal.id);
        assert.equal(value.state, decision === 'deny' ? 'denied' : 'done');
        assert.equal(Boolean(outcome.isError), decision === 'deny');
        if (decision === 'confirm') assert.equal(value.result.text, text);
      } finally {
        finishTask?.();
      }
    }
    const receipts = pluginReceipts(f.store.db);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].text, '确认后的请求');
  },
);
