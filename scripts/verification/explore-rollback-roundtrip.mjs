import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { constants, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createExplore as current } from '../../server/explore.mjs';

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const text = '重复选文';
const article = text + '\n𠀀[[术语]]\n' + text;
const reply = text + '\n第二段[[术语]]\n' + text;
const question = '请比较 [[术语]] 中的' + text;

async function loadModules(paths) {
  const urls = paths.map((path) => pathToFileURL(path).href);
  // Resolve only the dependency of these two verified modules, without linking node_modules
  // into the build context or importing packages from an output directory.
  const zod = import.meta.resolve('zod');
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'zod' && urls.includes(context.parentURL))
        return { url: zod, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try {
    return await Promise.all(urls.map(async (url) => (await import(url)).createExplore));
  } finally {
    hooks.deregister();
  }
}

function client(create, db, owner, complete) {
  const app = create(db, { complete });
  return async (route = '', input) => {
    let data;
    await app.handle(
      { method: input ? 'POST' : 'GET', headers: {} },
      '/api/explore' + route,
      new EventEmitter(),
      (status, result) => {
        assert.equal(
          status,
          input && ['/conversations', '/highlights'].includes(route) ? 201 : 200,
        );
        data = JSON.parse(JSON.stringify(result));
      },
      { id: owner },
      async () => input,
    );
    assert.ok(data);
    return data;
  };
}

function integrity(db) {
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.deepEqual(
    db
      .prepare('PRAGMA quick_check')
      .all()
      .map((row) => row.quick_check),
    ['ok'],
  );
  assert.deepEqual(
    db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => row.integrity_check),
    ['ok'],
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  return { quick_check: 'ok', integrity_check: 'ok', foreign_key_check: 0 };
}

async function withDb(file, readOnly, action) {
  const db = new DatabaseSync(file, { readOnly, enableForeignKeyConstraints: true });
  try {
    await action(db);
    return integrity(db);
  } finally {
    db.close();
  }
}

// Both the historical run and the shallow-checkout tests exercise this writer. The
// former supplies the original module, the latter the current legacy-input contract.
export async function writeFixture(file, writer) {
  writeFileSync(file, '', { flag: 'wx' });
  const owner = randomUUID(),
    other = randomUUID();
  let rootId, foreignId;
  const initial = await withDb(file, false, async (db) => {
    db.exec('CREATE TABLE users(id TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO users VALUES (?),(?)').run(owner, other);
    const old = client(writer, db, owner);
    const root = (await old('/conversations', { relation: 'root', importText: article }))
      .conversation;
    rootId = root.id;
    assert.equal(root.anchor, null);
    await old('/conversations', {
      relation: 'child',
      sourceConversationId: rootId,
      anchor: '旧字符串',
    });
    await old('/highlights', { conversationId: rootId, quote: '旧摘录' });
    const foreign = client(writer, db, other);
    foreignId = (await foreign('/conversations', { relation: 'root', importText: '另一账号' }))
      .conversation.id;
  });
  let snapshot, foreignSnapshot;
  const cases = [];
  const forward = await withDb(file, false, async (db) => {
    const active = client(current, db, owner, async () => reply);
    const previous = await active();
    assert.equal(previous.conversations.length, 2);
    assert.equal(previous.conversations.find((c) => c.id === rootId).anchor, null);
    assert.equal(previous.conversations.find((c) => c.id !== rootId).anchor, '旧字符串');
    assert.equal(previous.highlights[0].quote, '旧摘录');
    const {
      conversation: { messages },
    } = await active('/chat', { conversationId: rootId, text: question });
    assert.deepEqual(
      messages.map((m) => m.text),
      [question, reply],
    );
    for (const [messageId, sourceOffset] of [
      [undefined, 0],
      [undefined, article.replace('[[术语]]', '术语').lastIndexOf(text)],
      [messages[0].id, question.indexOf(text)],
      [messages[1].id, reply.replace('[[术语]]', '术语').lastIndexOf(text)],
    ]) {
      const { conversation } = await active('/conversations', {
        relation: 'child',
        sourceConversationId: rootId,
        sourceMessageId: messageId,
        anchor: text,
        sourceOffset,
      });
      const { highlight } = await active('/highlights', {
        conversationId: rootId,
        messageId,
        quote: text,
        sourceOffset,
      });
      assert.equal(conversation.anchor, text);
      assert.equal(highlight.quote, text);
      assert.equal(conversation.sourceMessageId, messageId ?? null);
      assert.equal(highlight.messageId, messageId ?? null);
      assert.equal(conversation.sourceOffset, sourceOffset);
      assert.equal(highlight.sourceOffset, sourceOffset);
      cases.push({ conversation: conversation.id, highlight: highlight.id, sourceOffset });
    }
    const foreign = client(current, db, other);
    await foreign('/highlights', { conversationId: foreignId, quote: '另一账号', sourceOffset: 0 });
    await assert.rejects(
      foreign('/highlights', { conversationId: rootId, quote: text, sourceOffset: 0 }),
      { status: 404 },
    );
    snapshot = await active();
    foreignSnapshot = await foreign();
    assert.equal(snapshot.highlights.length, 5);
    assert.equal(snapshot.conversations.length, 6);
    assert.deepEqual(
      foreignSnapshot.conversations.map((c) => c.id),
      [foreignId],
    );
    assert.equal(foreignSnapshot.highlights.length, 1);
  });
  return { owner, other, cases, snapshot, foreignSnapshot, initial, forward };
}

function legacyView(snapshot) {
  const result = structuredClone(snapshot);
  for (const item of [...result.conversations, ...result.highlights]) delete item.sourceOffset;
  return result;
}

export async function verifyRoundtrip(scratch, originalPath, patchedPath) {
  const [original, patched] = await loadModules([originalPath, patchedPath]);
  const file = join(scratch, 'synthetic.sqlite');
  const { owner, other, cases, snapshot, foreignSnapshot, initial, forward } = await writeFixture(
    file,
    original,
  );
  const before = digest(file);
  const types = (view) => [
    typeof view.conversations.find((c) => c.id === cases[0].conversation).anchor,
    typeof view.highlights.find((h) => h.id === cases[0].highlight).quote,
  ];
  let unpatchedTypes, compatibleTypes;
  const unpatched = await withDb(file, true, async (db) => {
    const broken = await client(original, db, owner)();
    unpatchedTypes = types(broken);
    for (const item of cases) {
      const stored = { text, sourceOffset: item.sourceOffset };
      assert.deepEqual(broken.conversations.find((c) => c.id === item.conversation).anchor, stored);
      assert.deepEqual(broken.highlights.find((h) => h.id === item.highlight).quote, stored);
    }
  });
  const afterUnpatched = digest(file);
  assert.equal(afterUnpatched, before);
  const rollback = await withDb(file, true, async (db) => {
    const restored = await client(patched, db, owner)();
    compatibleTypes = types(restored);
    assert.deepEqual(compatibleTypes, ['string', 'string']);
    assert.deepEqual(restored, legacyView(snapshot));
    assert.deepEqual(await client(patched, db, other)(), legacyView(foreignSnapshot));
  });
  const afterRollback = digest(file);
  assert.equal(afterRollback, before);
  const reopen = await withDb(file, true, async (db) => {
    assert.deepEqual(await client(current, db, owner)(), snapshot);
    assert.deepEqual(await client(current, db, other)(), foreignSnapshot);
  });
  const afterReopen = digest(file);
  assert.equal(afterReopen, before);

  // Model calls write receipts and messages. Exercise those routes on a disposable clone.
  const clone = join(scratch, 'model.sqlite');
  copyFileSync(file, clone, constants.COPYFILE_EXCL);
  const inputs = [];
  const models = await withDb(clone, false, async (db) => {
    const old = client(patched, db, owner, async (messages, options) => {
      assert.equal(options.owner, owner);
      inputs.push(messages);
      return options.json ? JSON.stringify({ passed: false, feedback: '合成反馈' }) : '合成回答';
    });
    const { conversation, highlight } = cases.at(-1);
    const { conversation: result } = await old('/chat', {
      conversationId: conversation,
      text: '检查引文',
    });
    assert.equal(result.anchor, text);
    const context = JSON.parse(inputs[0].at(-2).content.split('\n')[1]);
    assert.equal(context.sourceContext.at(-1).anchor, text);
    const verified = await old('/feynman-verify', {
      highlightId: highlight,
      explanation: '合成复述',
    });
    assert.equal(verified.highlight.quote, text);
    assert.deepEqual(JSON.parse(inputs[1][1].content), { quote: text, explanation: '合成复述' });
    assert.equal(inputs.length, 2);
    await assert.rejects(
      client(patched, db, other)('/highlights', { conversationId: conversation, quote: text }),
      { status: 404 },
    );
    assert.deepEqual(await client(patched, db, other)(), legacyView(foreignSnapshot));
  });
  assert.equal(digest(file), before);
  return {
    sqlite: process.versions.sqlite,
    accounts: 2,
    offsets: cases.map((c) => c.sourceOffset),
    unpatchedTypes,
    compatibleTypes,
    modelInputs: ['chat', 'feynman-verify'],
    databaseSha256: { before, afterUnpatched, afterRollback, afterReopen },
    pragma: { initial, forward, unpatched, rollback, reopen, models },
  };
}
