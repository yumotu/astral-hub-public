import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createStore } from '../server/store.mjs';

test(
  'SQLite store waits for a concurrent writer holding the WAL write lock',
  { timeout: 10_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'astral-store-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'astral.sqlite');
    const store = createStore(path);
    t.after(() => store.close());
    assert.equal(store.db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);

    const writer = new Worker(
      `
    const { DatabaseSync } = require('node:sqlite');
    const { parentPort, workerData } = require('node:worker_threads');
    const db = new DatabaseSync(workerData);
    db.exec('BEGIN IMMEDIATE');
    db.prepare("INSERT INTO private_records (owner, id, data) VALUES (?, ?, ?)").run(
      'legacy', 'first', '{"writer":1}'
    );
    parentPort.once('message', () => {
      setTimeout(() => {
        db.exec('COMMIT');
        db.close();
      }, 200);
    });
    parentPort.postMessage('locked');
    `,
      { eval: true, workerData: path, execArgv: [] },
    );
    t.after(() => writer.terminate());
    assert.deepEqual(await once(writer, 'message'), ['locked']);
    const exited = once(writer, 'exit');
    writer.postMessage('release');
    assert.deepEqual(store.sync([{ id: 'second', data: { writer: 2 } }]), [
      { id: 'first', deleted: false, data: { writer: 1 } },
      { id: 'second', deleted: false, data: { writer: 2 } },
    ]);
    assert.deepEqual(await exited, [0]);
  },
);
