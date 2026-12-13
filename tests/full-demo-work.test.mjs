import assert from 'node:assert/strict';
import test from 'node:test';
import { createFullDemoRouter } from '../web/src/full-demo-runtime.ts';

const origin = 'https://demo.astral.invalid';
const assistant = '/assistant/conversations';
const remote = '/agent/remote/conversations/';
const id = () => crypto.randomUUID();
async function session() {
  const route = createFullDemoRouter(origin);
  const send = (path, body) =>
    route(
      new Request(
        origin + '/api' + path,
        body === undefined
          ? {}
          : {
              method: 'POST',
              ...(body instanceof Blob
                ? { body }
                : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
            },
      ),
    );
  const get = async (path, body, status = 200) => {
    const result = await send(path, body);
    assert.equal(result.status, status, path);
    return result.json();
  };
  const {
    targets: [target],
    conversations,
  } = await get(assistant);
  const create = async () =>
    remote + (await get(assistant, { id: id(), target }, 201)).conversation.active.nativeId;
  const remove = (path) => route(new Request(origin + '/api' + path, { method: 'DELETE' }));
  return { get, send, remove, create, target, conversations };
}
test('全站演示工作模式仅支持 DPH，旧对话可读，切换不自动发消息', async () => {
  const { get, target, conversations } = await session();
  const old = conversations.find((c) => c.title === '星屿演示项目回顾');
  assert.ok(old);
  await get('/pi/conversations/' + old.active.nativeId);
  for (const path of [
    '/pi/submissions',
    '/pi/message',
    '/pi/tasks',
    '/pi/conversations/' + old.active.nativeId + '/fork',
  ])
    await get(path, {}, 410);
  const request = { id: id(), target };
  await get(assistant, { ...request, target: { ...target, projectId: id() } }, 400);
  const a = await get(assistant, request, 201);
  assert.deepEqual(await get(assistant, request), a);
  const change = assistant + '/' + old.id + '/switch';
  const op = { id: id(), target };
  await get(change, request, 409);
  const migrated = await get(change, op, 201);
  await get(assistant, op, 409);
  assert.deepEqual(await get(change, op), migrated);
  const c = migrated.conversation;
  assert.deepEqual(c.segments, [...old.segments, c.active]);
  assert.equal(c.active.runtime.backend, 'dsh');
  assert.deepEqual((await get(remote + c.active.nativeId)).conversation.messages, []);
});
test('DPH 仿真附件按会话隔离，重试仅一轮回复，重置不留记录', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { get, send, create } = await session();
  const a = await create(),
    b = await create();
  const { file } = await get(a + '/files?name=sample.txt', new Blob(['synthetic']), 201);
  assert.equal(file.source, 'dsh');
  const filePath = '/files/' + file.id;
  assert.equal(await (await send(a + filePath)).text(), 'synthetic');
  await get(b + filePath, undefined, 404);
  const req = { id: id(), text: '验收一轮', attachments: [file.id] };
  await get(b + '/prompt', req, 404);
  const first = await get(a + '/prompt', req, 202);
  assert.equal(first.operation.state, 'running');
  assert.deepEqual(await get(a + '/prompt', req), first);
  for (const delta of [
    { text: '另一个问题' },
    { mode: 'steer' },
    { attachments: [] },
    { id: id() },
  ])
    await get(a + '/prompt', { ...req, ...delta }, 409);
  await get(b + '/prompt', req, 409);
  t.mock.timers.tick(521);
  const done = await get(a + '/prompt', req);
  assert.equal(done.operation.state, 'done');
  assert.equal(done.conversation.messages.length, 2);
  assert.match(done.conversation.messages.at(-1).text, /已附上 1 份材料/);
  const fresh = await session();
  await fresh.get(a, undefined, 404);
  await fresh.get(a + filePath, undefined, 404);
  assert.ok(!fresh.conversations.some((c) => remote + c.active.nativeId === a));
});
test('DPH 演示可移除本会话未提交的文件，已发送或其他会话的文件不受影响', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { create, get, remove } = await session();
  const a = await create(),
    b = await create();
  const data = new Blob(['sample']);
  await get(a + '/files', data, 400);
  const upload = () => get(a + '/files?name=sample.txt', data, 201);
  const { file: old } = await upload();
  const { file } = await upload();
  assert.equal((await remove(b + '/files/' + old.id)).status, 404);
  assert.deepEqual((await get(a + '/files')).files, [old, file]);
  assert.deepEqual((await get(b + '/files')).files, []);
  assert.equal((await remove(a + '/files/' + old.id)).status, 200);
  await get(a + '/files/' + old.id, undefined, 404);
  const message = { id: id(), text: '核对材料', attachments: [old.id] };
  await get(a + '/prompt', message, 404);
  await get(a + '/prompt', { ...message, attachments: [file.id] }, 202);
  assert.equal((await remove(a + '/files/' + file.id)).status, 409);
  t.mock.timers.tick(521);
  assert.equal((await remove(a + '/files/' + file.id)).status, 409);
  assert.deepEqual((await get(a + '/files')).files, [file]);
});
test('DPH 仿真停止后迟到的回复不覆盖已停止记录', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { create, get } = await session();
  const a = await create();
  await get(a + '/prompt', { id: id(), text: '停止演示' }, 202);
  const stop = { id: id() };
  const { conversation } = await get(a + '/stop', stop);
  assert.equal(conversation.runState.state, 'stopped');
  assert.equal(conversation.actions[0].state, 'cancelled');
  t.mock.timers.tick(550);
  assert.deepEqual((await get(a)).conversation, conversation);
  await get(a + '/prompt', { id: id(), text: '继续下一条' }, 202);
  assert.equal((await get(a + '/stop', stop)).conversation.status, 'running');
  t.mock.timers.tick(521);
  assert.equal((await get(a)).conversation.status, 'done');
});
