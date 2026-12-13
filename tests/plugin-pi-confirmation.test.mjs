import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import appTools from '../deploy/pi/app-tools.mjs';
import { pluginApp } from './fixtures/plugin-app.mjs';
import { workDph } from './fixtures/work-dph.mjs';
import {
  confirmationFiles,
  confirmationFunction,
  exercisePluginDecision,
  pluginReceipts,
} from './fixtures/plugin-confirmation.mjs';

test(
  'Pi app_functions client retains plugin confirmation semantics with a real DPH Work capability',
  { timeout: 30_000 },
  async (t) => {
    const dph = workDph();
    const f = await pluginApp(t, {
      dshRemote: dph.config,
      piConfig: { url: 'http://synthetic-retired-pi', token: 'synthetic-only', fetch: () => assert.fail('ordinary Work must not invoke Pi') },
    });
    const scopes = new Map();
    // Drive the real historical Pi-side plugin client against an isolated
    // translator. Every command is authenticated by the actual DPH gateway.
    const compat = createServer(async (request, response) => {
      try {
        const auth = /^Bearer (.+)$/.exec(request.headers.authorization || '')?.[1];
        const id = auth && scopes.get(auth);
        if (request.method !== 'POST' || request.url !== '/app-access' || !id) {
          response.writeHead(403).end(JSON.stringify({ error: 'Unknown capability' }));
          return;
        }
        const chunks = [];
        for await (const bytes of request) chunks.push(bytes);
        const action = JSON.parse(Buffer.concat(chunks));
        const result = await dph.call(f.request, id, action, auth);
        response.writeHead(result.status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(result.body));
      } catch {
        response.writeHead(400).end(JSON.stringify({ error: 'Invalid synthetic transport input' }));
      }
    });
    await new Promise((resolve) => compat.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      compat.closeAllConnections();
      await new Promise((resolve) => compat.close(resolve));
    });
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
      const conversation = await dph.open(f.request, f.owner.token);
      const scope = await dph.begin(f.request, f.owner.token, conversation, taskId, text);
      assert.ok(scope.token);
      scopes.set(scope.token, taskId);

      let tool;
      const previous = process.env.ASTRAL_APP_ACCESS_URL;
      const previousToken = process.env.ASTRAL_APP_ACCESS_TOKEN;
      try {
        process.env.ASTRAL_APP_ACCESS_URL = 'http://127.0.0.1:' + compat.address().port + '/app-access';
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
        dph.finish(taskId);
      }
    }
    const receipts = pluginReceipts(f.store.db);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].text, '确认后的请求');
  },
);
