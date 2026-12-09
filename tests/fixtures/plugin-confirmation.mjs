import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { pluginFiles, pluginManifest } from './plugin-zip.mjs';

const pluginId = 'confirmation-test';
export const confirmationFunction = `plugin.${pluginId}.record`;
export const confirmationTitle = (text) => `记录验收回执：${text}`;

export const confirmationFiles = pluginFiles({
  manifest: {
    ...pluginManifest,
    id: pluginId,
    permissions: { storage: true },
    functions: [
      {
        ...pluginManifest.functions[0],
        id: 'record',
        description: '经确认后在隔离插件存储里写入一条验收回执。',
        confirmation: 'required',
      },
    ],
  },
  code: `export const functions = {
    record: {
      async prepare(input) {
        return { title: '记录验收回执：' + input.text, private: { text: input.text } };
      },
      async commit(data, ctx) {
        const receipt = 'receipt-' + crypto.randomUUID();
        await ctx.storage.set(receipt, data.text);
        return { receipt, text: data.text };
      }
    }
  };`,
});

export function pluginReceipts(db) {
  return db
    .prepare('SELECT owner, key, value FROM plugin_storage WHERE plugin=? ORDER BY key')
    .all(pluginId)
    .map(({ owner, key, value }) => ({ owner, receipt: key, text: JSON.parse(value) }));
}

export async function exercisePluginDecision({
  request,
  db,
  owner,
  member,
  taskId,
  text,
  decision,
  signal,
}) {
  const pending = `/app-functions/requests?taskId=${taskId}`;
  const authorization = `Bearer ${owner.token}`;
  const otherAuthorization = `Bearer ${member.token}`;
  const before = pluginReceipts(db);
  let proposal;
  while (!proposal) {
    signal.throwIfAborted();
    const waiting = await request(pending, undefined, authorization);
    assert.equal(waiting.status, 200);
    proposal = waiting.body.requests.find((entry) => entry.name === confirmationFunction);
    if (!proposal) await sleep(100, undefined, { signal });
  }
  assert.equal(proposal.state, 'prepared');
  assert.deepEqual(proposal.preview, { title: confirmationTitle(text) });
  assert.deepEqual(pluginReceipts(db), before, 'Preparing a proposal must not write a receipt.');

  const action = (name, token = authorization) =>
    request(`/app-functions/requests/${proposal.id}/${name}`, {}, token);
  assert.deepEqual((await request(pending, undefined, otherAuthorization)).body.requests, []);
  assert.equal((await action('confirm', otherAuthorization)).status, 404);
  assert.deepEqual(pluginReceipts(db), before);

  if (decision === 'deny') {
    const denied = await action('deny');
    assert.equal(denied.status, 200);
    assert.equal(denied.body.state, 'denied');
    const replayed = await action('confirm');
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.state, 'denied');
    assert.deepEqual(pluginReceipts(db), before);
  } else {
    const concurrent = await Promise.all([action('confirm'), action('confirm')]);
    for (const response of concurrent) {
      assert.equal(response.status, 200);
      assert.equal(response.body.id, proposal.id);
      assert.ok(['running', 'done'].includes(response.body.state), JSON.stringify(response.body));
    }
    assert.ok(concurrent.some(({ body }) => body.state === 'done'));
    const replayed = await action('confirm');
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.state, 'done');
    const receipts = pluginReceipts(db);
    assert.equal(receipts.length, before.length + 1);
    const { receipt } = replayed.body.result;
    assert.deepEqual(replayed.body.result, { receipt, text });
    assert.equal(typeof receipt, 'string');
    assert.deepEqual(
      receipts.find((entry) => entry.receipt === receipt),
      { owner: owner.user.id, receipt, text },
    );
  }
  assert.deepEqual((await request(pending, undefined, authorization)).body.requests, []);
  return proposal;
}
