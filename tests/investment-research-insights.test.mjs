import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createInvestmentResearch } from '../server/investment-research.mjs';

const owner = { id: randomUUID(), sessionHash: 'owner-session' };
const other = { id: randomUUID(), sessionHash: 'other-session' };
const target = { connectionId: randomUUID(), projectId: randomUUID() };
const fund = { kind: 'fund', code: '016790' };
const stock = { kind: 'stock', code: 'sh600519' };
const now = Date.parse('2026-11-30T03:04:00Z');
const date = '2026-11-27';
const insightLabels = ['基本资料', 'Agent 评价', '观察建议'];

function finding(field, label, slug, value) {
  return {
    field,
    label,
    value,
    sourceUrl: 'https://issuer.example.com/disclosures/' + slug,
    sourceTitle: '发行人公开披露',
    asOf: date,
    status: 'verified',
  };
}

const profile = finding('profile', '基本资料', 'profile', '公募债券型基金，A 类份额。');
const evaluation = finding('evaluation', 'Agent 评价', 'risk', '报告期信用债占比提高，信用风险值得关注。');
const watch = finding('watch', '观察建议', 'report', '下一期报告披露后核对信用债占比变化。');
const dividends = finding('dividends', '分红公告', 'distribution', '报告期内未实施利润分配。');
const stockInsights = [
  finding('profile', '基本资料', 'listed-company', '沪市上市公司，主营白酒生产和销售。'),
  finding('evaluation', 'Agent 评价', 'business-risk', '收入集中于主要产品，需关注需求波动。'),
  finding('watch', '观察建议', 'financial-report', '后续关注定期报告的渠道销售变化。'),
];
const delivered = ({ status, ...data }) => ({ ...data, updatedAt: new Date(now).toISOString(), stale: false });

function setup(t, baselineMissing, legacy) {
  const directory = mkdtempSync(join(tmpdir(), 'astral-investment-insights-'));
  const file = join(directory, 'store.sqlite');
  let db = new DatabaseSync(file);
  db.exec(`CREATE TABLE dsh_conversations (
    owner TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY(owner,id)
  );
  CREATE TABLE dsh_actions (
    owner TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY(owner,id)
  );`);
  const results = new Map();
  const submissions = [];
  let old;
  if (legacy) {
    // Released local research databases have this key and no coverage_version.
    db.exec(`CREATE TABLE investment_research_jobs (
      owner TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, day TEXT NOT NULL,
      conversation_id TEXT NOT NULL, prompt_id TEXT NOT NULL, missing TEXT NOT NULL,
      status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      transport TEXT NOT NULL DEFAULT 'remote', local_session_id TEXT,
      PRIMARY KEY(owner, kind, code, day)
    );
    CREATE TABLE investment_research_findings (
      owner TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, label TEXT NOT NULL,
      finding TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(owner, kind, code, label)
    );`);
    old = { id: randomUUID(), promptId: randomUUID() };
    db.prepare('INSERT INTO investment_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(owner.id, fund.kind, fund.code, '2026-11-30', old.id, old.promptId, JSON.stringify([dividends.label]), legacy, now - 10, now - 10, 'local', old.id);
    if (legacy === 'complete') {
      const { status, ...saved } = dividends;
      db.prepare('INSERT INTO investment_research_findings VALUES(?,?,?,?,?,?)')
        .run(owner.id, fund.kind, fund.code, dividends.label, JSON.stringify(saved), now - 10);
    }
  }
  const options = {
    now: () => now,
    service: { async assetResearch() { return { missing: baselineMissing }; } },
    sessionActive: () => true,
    local: {
      ownerId: owner.id,
      target,
      async available() { return true; },
      async submit({ id, promptId, text, onSession }) {
        submissions.push({ id, promptId, text });
        onSession(id);
        return { state: 'accepted' };
      },
      async read({ nativeSessionId, promptId }) {
        return results.get(nativeSessionId)?.promptId === promptId
          ? results.get(nativeSessionId).value
          : null;
      },
    },
    remote: {
      assertLocal() { throw Object.assign(new Error('当前账号没有此工作区'), { status: 403 }); },
    },
  };
  let research = createInvestmentResearch(db, options);
  t.after(() => {
    research.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  async function request(actor, path, method, payload) {
    let result;
    const url = new URL('/api/investment/research' + path, 'https://app.example.com');
    const handled = await research.handle({ method }, url, (status, body) => {
      result = { status, body };
    }, actor, async () => payload);
    assert.equal(handled, true);
    return result;
  }
  const enable = () => request(owner, '/preferences', 'PATCH', { target, automatic: true });
  const read = async (actor, asset) => (await request(actor, '?' + new URLSearchParams(asset), 'GET')).body;
  const submit = (actor, asset) => request(actor, '', 'POST', { ...asset, target });
  async function complete(asset, job, findings, evidence = findings.map(({ sourceUrl }) => sourceUrl)) {
    results.set(job.id, {
      promptId: job.promptId,
      value: { status: 'complete', text: JSON.stringify({ ...asset, findings }), evidence },
    });
    await read(owner, asset);
    await settle();
    return await read(owner, asset);
  }
  function restart() {
    research.close();
    db.close();
    db = new DatabaseSync(file);
    research = createInvestmentResearch(db, options);
  }
  return { enable, read, submit, complete, restart, submissions, old };
}

function labels(result) {
  return [...result].map(({ label }) => label).sort();
}

test('DPH coverage runs once for research insights when regular stock data has no gaps', async (t) => {
  const api = setup(t, []);
  assert.equal((await api.enable()).status, 200);
  const initial = await api.read(owner, stock);
  assert.equal(initial.canSubmit, true);
  assert.deepEqual([...initial.missing].sort(), [...insightLabels].sort());

  const admitted = await Promise.all([
    api.submit(owner, stock),
    api.submit(owner, { ...stock, code: '600519.SH' }),
    api.submit(owner, { ...stock, code: '600519' }),
  ]);
  assert.ok(admitted.every(({ status }) => status === 202));
  assert.equal(api.submissions.length, 1);
  const [job] = api.submissions;
  assert.match(job.text, /"code":"sh600519"/);
  for (const label of insightLabels) assert.ok(job.text.includes(label));

  const result = await api.complete(stock, job, stockInsights);
  assert.equal(result.status, 'complete');
  assert.equal(result.canSubmit, false);
  assert.deepEqual(result.missing, []);
  for (const expected of stockInsights)
    assert.deepEqual(result.findings.find(({ label }) => label === expected.label), delivered(expected));
  assert.deepEqual((await api.read(other, stock)).findings, []);
  await assert.rejects(api.submit(other, stock), { status: 403 });
  api.restart();
  assert.deepEqual((await api.read(owner, stock)).findings, result.findings);
  await api.submit(owner, stock);
  assert.equal(api.submissions.length, 1);
});

test('the first automatic fund lookup bundles the ordinary gaps with all three insights', async (t) => {
  const api = setup(t, [dividends.label]);
  await api.enable();
  const required = [dividends.label, ...insightLabels].sort();
  assert.deepEqual([...(await api.read(owner, fund)).missing].sort(), required);
  await api.submit(owner, fund);
  assert.equal(api.submissions.length, 1);
  const [job] = api.submissions;
  assert.ok(required.every((label) => job.text.includes('"label":"' + label + '"')));
  const result = await api.complete(fund, job, [profile, evaluation, watch, dividends]);
  assert.deepEqual(labels(result.findings), required);
  assert.deepEqual(result.missing, []);
});

test('migrates a same-day completed fact lookup and reserves one coverage run for the missing insights', async (t) => {
  const api = setup(t, [dividends.label], 'complete');
  await api.enable();
  const initial = await api.read(owner, fund);
  assert.deepEqual(labels(initial.findings), [dividends.label]);
  assert.equal(initial.canSubmit, true);
  assert.deepEqual([...initial.missing].sort(), [...insightLabels].sort());

  await Promise.all([api.submit(owner, fund), api.submit(owner, fund)]);
  assert.equal(api.submissions.length, 1);
  const [job] = api.submissions;
  assert.ok(insightLabels.every((label) => job.text.includes(label)));
  assert.equal(job.text.includes('"label":"分红公告"'), false);
  const result = await api.complete(fund, job, [profile, evaluation, watch], [profile.sourceUrl, evaluation.sourceUrl]);
  assert.deepEqual(labels(result.findings), [profile.label, evaluation.label, dividends.label].sort());
  assert.deepEqual(result.missing, [watch.label]);
  assert.equal(result.canSubmit, false);
  assert.equal(result.findings.find(({ label }) => label === dividends.label).sourceUrl, dividends.sourceUrl);
  api.restart();
  await api.submit(owner, fund);
  assert.equal(api.submissions.length, 1);
});

test('waits for a migrated same-day in-flight job before admitting insights coverage', async (t) => {
  const api = setup(t, [dividends.label], 'running');
  await api.enable();
  assert.equal((await api.read(owner, fund)).canSubmit, false);
  await api.submit(owner, fund);
  assert.equal(api.submissions.length, 0);

  const settled = await api.complete(fund, api.old, [dividends]);
  assert.deepEqual(labels(settled.findings), [dividends.label]);
  assert.equal(settled.canSubmit, true);
  await api.submit(owner, fund);
  assert.equal(api.submissions.length, 1);
  assert.ok(insightLabels.every((label) => api.submissions[0].text.includes(label)));
});
