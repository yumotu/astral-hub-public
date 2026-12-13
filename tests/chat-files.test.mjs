import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/index.mjs';
import { documentFixtures } from './fixtures/document-files.mjs';
import { maxFileBytes } from '../server/files.mjs';
import { workDph } from './fixtures/work-dph.mjs';

test('members can upload and send real-format attachments without sharing files or gaining administrator tools', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-member-attachments-'));
  const admin = 'synthetic-member-upload-admin-'.repeat(2);
  const dph = workDph();
  const app = await createApp({
    dataDir: dir,
    token: admin,
    dshRemote: dph.config,
    piConfig: { url: 'http://synthetic-retired-pi', token: 'synthetic-only', fetch: () => assert.fail('ordinary Work must not invoke Pi') },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const request = async (path, body, auth) => {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const owner = (await request('/auth/bootstrap', {
    username: 'uploadowner', displayName: 'Synthetic owner',
    password: 'Synthetic-Password-12345!', adminToken: admin,
  })).body;
  const members = [];
  for (const username of ['uploadmember_a', 'uploadmember_b']) {
    const invite = (await request('/auth/invitations', {}, owner.token)).body;
    const registered = await request('/auth/register', {
      username, displayName: 'Synthetic member',
      password: 'Synthetic-Password-12345!', invite: invite.code,
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.user.role, 'member');
    members.push(registered.body);
  }
  const conversation = await dph.open(request, members[0].token), attachments = [];
  const files = dph.path(conversation) + '/files';
  const fixtures = [
    ...documentFixtures(),
    { name: '16MiB-member.txt', bytes: Buffer.alloc(16 * 1024 * 1024, 65) },
  ];
  for (const file of fixtures) {
    const response = await fetch(base + `${files}?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + members[0].token, 'Content-Type': 'application/octet-stream' },
      body: file.bytes,
    });
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    attachments.push(result.file.id);
    const path = `${files}/${result.file.id}`;
    const downloaded = await fetch(base + path, { headers: { Authorization: 'Bearer ' + members[0].token } });
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file.bytes);
    for (const auth of [owner.token, members[1].token])
      assert.equal((await request(path, undefined, auth)).status, 404);
    assert.equal((await request(path)).status, 401);
  }
  const boundary = Buffer.alloc(maxFileBytes, 66);
  const boundaryResponse = await fetch(base + `${files}?name=50MiB-boundary.txt`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + members[0].token, 'Content-Type': 'application/octet-stream' },
    body: boundary,
  });
  assert.equal(boundaryResponse.status, 201);
  const boundaryFile = (await boundaryResponse.json()).file;
  assert.equal(boundaryFile.bytes, maxFileBytes);
  assert.equal((await request(`${files}/${boundaryFile.id}`, undefined, members[1].token)).status, 404);
  attachments.push(boundaryFile.id);
  const id = randomUUID();
  const foreign = await request(dph.path(conversation) + '/prompt',
    { id, text: '读取这些附件', attachments }, members[1].token);
  assert.equal(foreign.status, 404);
  assert.equal(app.store.db.prepare('SELECT count(*) n FROM dsh_app_tasks').get().n, 0);
  await dph.begin(request, members[0].token, conversation, id, '读取这些附件', attachments);
  const list = await dph.call(request, id, {
    action: 'invoke', name: 'attachments.list', input: {}, callId: 'member-files',
  });
  assert.equal(list.body.state, 'done', JSON.stringify(list.body));
  assert.deepEqual(list.body.result.files.map((file) => file.id), attachments);
  assert.equal(list.body.result.files.length, fixtures.length + 1);
  const catalog = await dph.call(request, id, { action: 'catalog' });
  assert.ok(catalog.body.functions.some(({name}) => name === 'attachments.list'));
  assert.ok(catalog.body.functions.every(({name}) => !name.startsWith('assistant.dsh_extension')));
  const sent = await request(dph.path(conversation), undefined, members[0].token);
  assert.deepEqual(sent.body.conversation.inputs[id].map((file) => file.id), attachments);
  assert.ok(sent.body.conversation.inputs[id].every((file) => !('path' in file)));
  dph.finish(id);

});

test('chat uploads, model access and downloads are conversation/account scoped, bounded and persistent', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-chat-files-')),
    admin = 'test-admin-token-00000000000000000000000';
  const dph = workDph();
  const options = {
    dataDir: dir,
    token: admin,
    dshRemote: dph.config,
    piConfig: { url: 'http://synthetic-retired-pi', token: 'synthetic-only', fetch: () => assert.fail('ordinary Work must not invoke Pi') },
  };
  let app = await createApp(options);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  let base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  t.after(async () => {
    await new Promise((r) => app.server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const request = async (path, data, token, method) => {
    const r = await fetch(base + path, {
      method: method || (data ? 'POST' : 'GET'),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: r.status, body: await r.json() };
  };
  const owner = (
    await request('/auth/bootstrap', {
      username: 'fileowner',
      displayName: 'Owner',
      password: 'Test-Password-12345!',
      adminToken: admin,
    })
  ).body;
  const invitation = (await request('/auth/invitations', {}, owner.token)).body;
  const member = (
    await request('/auth/register', {
      username: 'filemember',
      displayName: 'Member',
      password: 'Test-Password-12345!',
      invite: invitation.code,
    })
  ).body;
  const conversation = await dph.open(request, owner.token);
  const conversationPath = dph.path(conversation);
  const upload = async (name, bytes, token = owner.token) =>
    fetch(base + `${conversationPath}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
  assert.equal((await upload('../escape', 'no')).status, 400);
  assert.equal((await upload('large.txt', Buffer.alloc(maxFileBytes + 1))).status, 413);
  const uploaded = await upload('notes.txt', 'This file contains 2468.');
  assert.equal(uploaded.status, 201);
  const file = (await uploaded.json()).file;
  const path = `${conversationPath}/files/${file.id}`;
  assert.equal((await fetch(base + path)).status, 401);
  assert.equal((await request(path, undefined, member.token)).status, 404);
  assert.equal(
    (await request(`/agent/remote/conversations/${randomUUID()}/files/${file.id}`, undefined, owner.token))
      .status,
    404,
  );
  const downloaded = await fetch(base + path, {
    headers: { Authorization: 'Bearer ' + owner.token },
  });
  assert.equal(await downloaded.text(), 'This file contains 2468.');
  assert.match(downloaded.headers.get('content-disposition'), /attachment/);
  const turn = { id: randomUUID(), text: '读取附件', attachments: [file.id] };
  assert.equal((await request('/agent/remote/conversations/' + randomUUID() + '/prompt',
    { ...turn, id: randomUUID() }, owner.token)).status, 404);
  await dph.begin(request, owner.token, conversation, turn.id, turn.text, turn.attachments);
  const input = await dph.call(request, turn.id, {
    action: 'invoke', name: 'attachments.read', input: { id: file.id }, callId: 'read-original',
  });
  assert.match(input.body.result.content, /2468/);
  const transfer = await dph.exportFile(base, turn.id, 'summary.md', Buffer.from('Summary: 2468'));
  assert.ok([200, 201].includes(transfer.status));
  const artifact = (await transfer.json()).file;
  assert.equal(artifact.name, 'summary.md');
  const sent = (await request(conversationPath, undefined, owner.token)).body.conversation;
  assert.equal(sent.inputs[turn.id][0].id, file.id);
  assert.equal('path' in sent.inputs[turn.id][0], false);
  assert.deepEqual(sent.artifacts.map(({file}) => file.id), [artifact.id]);
  assert.equal(await (await fetch(base + conversationPath + '/files/' + artifact.id, {
    headers: { Authorization: 'Bearer ' + owner.token },
  })).text(), 'Summary: 2468');
  assert.equal((await request(path, undefined, owner.token, 'DELETE')).status, 409);
  assert.equal((await request(conversationPath + '/prompt', { ...turn, attachments: [] }, owner.token)).status, 409);
  dph.finish(turn.id);

  const formats = documentFixtures(), ids = [];
  for (const item of formats) {
    const result = await upload(item.name, item.bytes);
    assert.equal(result.status, 201);
    ids.push((await result.json()).file.id);
  }
  const round = randomUUID();
  await dph.begin(request, owner.token, conversation, round, '五类文件往返验收', ids);
  for (const item of formats) {
    const exported = await dph.exportFile(base, round, item.name, item.bytes);
    assert.ok([200, 201].includes(exported.status));
    const value = (await exported.json()).file;
    const fileUrl = conversationPath + '/files/' + value.id;
    const response = await fetch(base + fileUrl, { headers: { Authorization: 'Bearer ' + owner.token } });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), item.bytes);
    assert.equal((await request(fileUrl, undefined, member.token)).status, 404);
  }
  dph.finish(round);

  // Seed an already committed Pi download through its real staging API; the ordinary
  // runtime cannot reproduce the legacy turn and the recorded file remains readable.
  const legacy = randomUUID();
  const oldUpload = await fetch(base + `/pi/conversations/${legacy}/files?name=old.txt`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + owner.token }, body: 'Legacy bytes',
  });
  assert.equal(oldUpload.status, 201);
  const oldFile = (await oldUpload.json()).file;
  app.store.db.prepare(
    'INSERT INTO pi_turns(owner,id,conversation_id,input,output,attachments,created_at) VALUES(?,?,?,?,?,?,?)',
  ).run(owner.user.id, randomUUID(), legacy, 'Old input', 'Old output', JSON.stringify([oldFile]), new Date().toISOString());
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
  app = await createApp(options);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  assert.equal((await request(conversationPath, undefined, owner.token)).body.conversation.inputs[turn.id][0].id, file.id);
  const legacyRoute = '/pi/conversations/' + legacy;
  assert.equal((await request(legacyRoute, undefined, owner.token)).body.turns[0].attachments[0].id, oldFile.id);
  assert.equal((await request(legacyRoute, undefined, owner.token, 'DELETE')).status, 410);
  const legacyDownload = await fetch(base + legacyRoute + '/files/' + oldFile.id, {
    headers: { Authorization: 'Bearer ' + owner.token },
  });
  assert.equal(await legacyDownload.text(), 'Legacy bytes');
});
